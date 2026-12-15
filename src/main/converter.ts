import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  ClipMarkerBurst,
  ClipRecord,
  ConversionCompletedEvent,
  ConversionErrorEvent,
  ConversionProgress,
  Manifest,
  ManifestSchema,
  MarkerManifest,
  PresetId
} from '../shared/ipc'
import {
  formatLocalTimestamp,
  humanTitleForTarget,
  presetLabel,
  slugifyTarget
} from '../shared/presets'

export interface ConverterSettings {
  sceneSensitivity: number
  keyframeMode: 'scene' | 'fps'
  fixedFps: number
  maxKeyframes: number
  autoDeleteRaw: boolean
}

export interface ConversionJob {
  jobId: string
  sessionId: string
  inputWebm: string
  outputDir: string
  preset: PresetId
  elapsedMs: number
  fps: number
  markers: Array<{ timestampMs: number; label: string }>
  targetUrl?: string
  viewportTag?: string
  settings: ConverterSettings
  ffmpegPath: string
  ffprobePath: string
  /** Injectable clock for deterministic tests. */
  now?: Date
}

export interface ConversionResult {
  clip: ClipRecord
  folderPath: string
  manifestPath?: string
}

export type ProgressListener = (progress: ConversionProgress) => void

export interface ConversionQueueEvents {
  onProgress: (progress: ConversionProgress) => void
  onCompleted: (event: ConversionCompletedEvent) => void
  onError: (event: ConversionErrorEvent) => void
  onBusyChange?: (busy: boolean) => void
}

interface RunFfmpegOptions {
  binary: string
  args: string[]
  durationMs?: number
  onProgress?: (ratio: number) => void
  timeoutMs?: number
}

interface CommandResult {
  stderr: string
  stdout: string
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function parseLastFfmpegTime(text: string): number | null {
  const matches = [...text.matchAll(/time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g)]
  if (matches.length === 0) return null
  const match = matches[matches.length - 1]
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) return null
  return (hours * 3600 + minutes * 60 + seconds) * 1000
}

function runProcess(options: RunFfmpegOptions): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.binary, options.args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let stderrTail = ''
    let stdout = ''
    let settled = false
    let timer: NodeJS.Timeout | undefined

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!settled) {
          child.kill('SIGKILL')
        }
      }, options.timeoutMs)
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout = (stdout + chunk).slice(-200_000)
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-40_000)
      if (options.onProgress && options.durationMs && options.durationMs > 0) {
        const timeMs = parseLastFfmpegTime(chunk)
        if (timeMs !== null) {
          options.onProgress(clamp(timeMs / options.durationMs, 0, 1))
        }
      }
    })

    child.on('error', (error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(new Error(`Failed to launch media binary "${options.binary}": ${error.message}`))
    })

    child.on('close', (code, signal) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (code === 0) {
        resolve({ stderr: stderrTail, stdout })
        return
      }
      const reason = signal ? `signal ${signal}` : `exit code ${String(code)}`
      reject(
        new Error(
          `Media command failed (${reason}).\n${stderrTail.split('\n').slice(-24).join('\n') || 'No stderr output.'}`
        )
      )
    })
  })
}

function ffmpeg(binary: string, args: string[], options: Omit<RunFfmpegOptions, 'binary' | 'args'> = {}): Promise<CommandResult> {
  return runProcess({
    binary,
    args: ['-hide_banner', '-nostdin', '-y', ...args],
    ...options
  })
}

export async function probeDurationMs(ffprobePath: string, filePath: string): Promise<number> {
  try {
    const result = await runProcess({
      binary: ffprobePath,
      args: [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath
      ],
      timeoutMs: 20_000
    })
    const seconds = Number.parseFloat(result.stdout.trim())
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0
  } catch {
    return 0
  }
}

function safeReport(listener: ProgressListener | undefined, progress: ConversionProgress): void {
  try {
    listener?.(progress)
  } catch {
    // UI reporting must never abort the media pipeline.
  }
}

function createReporter(
  job: ConversionJob,
  listener: ProgressListener | undefined
): (stage: ConversionProgress['stage'], percent: number, message: string, detail?: string) => void {
  let lastPercent = 0
  return (stage, percent, message, detail) => {
    const bounded = clamp(percent, lastPercent, 100)
    lastPercent = bounded
    safeReport(listener, {
      jobId: job.jobId,
      sessionId: job.sessionId,
      preset: job.preset,
      stage,
      percent: Math.round(bounded),
      message,
      detail
    })
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.promises.access(target)
    return true
  } catch {
    return false
  }
}

async function ensureDir(dir: string): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true })
  return dir
}

async function listFrames(dir: string, prefix?: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(dir)
    return entries
      .filter((entry) => entry.toLowerCase().endsWith('.png'))
      .filter((entry) => (prefix ? entry.startsWith(prefix) : true))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((entry) => path.join(dir, entry))
  } catch {
    return []
  }
}

async function removeMatching(dir: string, prefix?: string): Promise<void> {
  const frames = await listFrames(dir, prefix)
  await Promise.all(frames.map((frame) => fs.promises.rm(frame, { force: true })))
}

async function uniquePath(basePath: string): Promise<string> {
  if (!(await pathExists(basePath))) return basePath
  const parsed = path.parse(basePath)
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = path.join(parsed.dir, `${parsed.name}_${index}${parsed.ext}`)
    if (!(await pathExists(candidate))) return candidate
  }
  return path.join(parsed.dir, `${parsed.name}_${crypto.randomUUID().slice(0, 8)}${parsed.ext}`)
}

async function moveFile(source: string, destination: string): Promise<void> {
  await ensureDir(path.dirname(destination))
  try {
    await fs.promises.rename(source, destination)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EXDEV') throw error
    await fs.promises.copyFile(source, destination)
    await fs.promises.rm(source, { force: true })
  }
}

function relativePath(baseDir: string, absolutePath: string): string {
  return path.relative(baseDir, absolutePath).split(path.sep).join('/')
}

async function encodeMp4(
  job: ConversionJob,
  outputMp4: string,
  crf: number,
  report: ReturnType<typeof createReporter>,
  basePercent: number,
  spanPercent: number
): Promise<void> {
  report('encoding', basePercent, 'Encoding MP4…', path.basename(outputMp4))
  await ffmpeg(
    job.ffmpegPath,
    [
      '-i',
      job.inputWebm,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-sn',
      '-dn',
      '-vf',
      "scale='min(1280,iw)':-2",
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      String(crf),
      '-preset',
      'fast',
      '-movflags',
      '+faststart',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      outputMp4
    ],
    {
      durationMs: Math.max(1, job.elapsedMs),
      onProgress: (ratio) => {
        const percent = basePercent + ratio * spanPercent
        report('encoding', percent, 'Encoding MP4…', `${Math.round(ratio * 100)}% · H.264 720p`)
      }
    }
  )
  report('encoding', basePercent + spanPercent, 'MP4 encoded', path.basename(outputMp4))
}

const TIMESTAMP_OVERLAY =
  "drawtext=text='%{pts\\:hms}':x=14:y=14:fontsize=30:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=7"

async function extractFrameSet(
  job: ConversionJob,
  sourceVideo: string,
  filterChain: string,
  frameLimit: number,
  pattern: string,
  framesDir: string
): Promise<boolean> {
  const args = (filter: string): string[] => [
    '-i',
    sourceVideo,
    '-vf',
    filter,
    '-fps_mode',
    'vfr',
    '-frames:v',
    String(frameLimit),
    '-start_number',
    '1',
    pattern
  ]

  try {
    await ffmpeg(job.ffmpegPath, args(`${filterChain},${TIMESTAMP_OVERLAY}`))
    return true
  } catch {
    // Older/minimal FFmpeg builds may lack drawtext support or a usable font.
    // The evidence pack must still be produced; retry without burned-in times.
    await removeMatching(framesDir, 'kf_')
    await ffmpeg(job.ffmpegPath, args(filterChain))
    return false
  }
}

async function extractKeyframes(
  job: ConversionJob,
  sourceVideo: string,
  keyframesDir: string,
  report: ReturnType<typeof createReporter>
): Promise<string[]> {
  await ensureDir(keyframesDir)
  const settings = job.settings
  const maxKeyframes = clamp(Math.round(settings.maxKeyframes), 3, 120)
  const pattern = path.join(keyframesDir, 'kf_%03d.png')

  report('keyframes', 60, 'Extracting keyframes…', settings.keyframeMode === 'scene' ? 'Smart scene detection' : `${settings.fixedFps} fps grid`)

  if (settings.keyframeMode === 'scene') {
    const threshold = clamp(settings.sceneSensitivity, 0.03, 0.25).toFixed(3)
    const timestamped = await extractFrameSet(
      job,
      sourceVideo,
      `scale='min(1280,iw)':-2,select='eq(n,0)+gt(scene,${threshold})'`,
      maxKeyframes,
      pattern,
      keyframesDir
    )
    let frames = await listFrames(keyframesDir, 'kf_')
    report(
      'keyframes',
      68,
      'Scene analysis complete',
      `${frames.length} frames at sensitivity ${threshold}${timestamped ? ' · timestamped' : ''}`
    )

    if (frames.length < 3) {
      report('keyframes', 69, 'Refining keyframes…', 'Scene detection was too subtle — falling back to 1 fps')
      await removeMatching(keyframesDir, 'kf_')
      await extractFrameSet(
        job,
        sourceVideo,
        "scale='min(1280,iw)':-2,fps=1",
        maxKeyframes,
        pattern,
        keyframesDir
      )
      frames = await listFrames(keyframesDir, 'kf_')
    }

    if (frames.length === 0) {
      // Absolute last resort: one frame at the beginning so the pack always has evidence.
      await ffmpeg(job.ffmpegPath, [
        '-i',
        sourceVideo,
        '-vf',
        "scale='min(1280,iw)':-2",
        '-frames:v',
        '1',
        '-start_number',
        '1',
        pattern
      ])
      frames = await listFrames(keyframesDir, 'kf_')
    }

    report('keyframes', 75, 'Keyframes extracted', `${frames.length} PNG keyframes`)
    return frames
  }

  const timestamped = await extractFrameSet(
    job,
    sourceVideo,
    `scale='min(1280,iw)':-2,fps=${clamp(settings.fixedFps, 1, 10)}`,
    maxKeyframes,
    pattern,
    keyframesDir
  )
  const frames = await listFrames(keyframesDir, 'kf_')
  report(
    'keyframes',
    75,
    'Keyframes extracted',
    `${frames.length} PNG keyframes at ${settings.fixedFps} fps${timestamped ? ' · timestamped' : ''}`
  )
  return frames
}

async function extractMarkerBursts(
  job: ConversionJob,
  sourceVideo: string,
  markersDir: string,
  accurateSeek: boolean,
  sourceDurationMs: number,
  report: ReturnType<typeof createReporter>
): Promise<MarkerManifest[]> {
  if (job.markers.length === 0) {
    report('markers', 88, 'No flagged moments', 'Markers skipped — press Flag Moment while recording to capture micro-bursts')
    return []
  }

  await ensureDir(markersDir)
  report('markers', 75, 'Extracting flagged bursts…', `${job.markers.length} marker${job.markers.length === 1 ? '' : 's'}`)

  const sorted = [...job.markers].sort((a, b) => a.timestampMs - b.timestampMs)
  const safeDurationMs = Math.max(100, sourceDurationMs || job.elapsedMs)
  const manifestMarkers: MarkerManifest[] = []

  for (let index = 0; index < sorted.length; index += 1) {
    const marker = sorted[index]
    if (!marker) continue
    const markerNumber = index + 1
    const label = marker.label.trim() || `Flagged moment ${markerNumber}`
    const timestampMs = clamp(marker.timestampMs, 0, Math.max(0, job.elapsedMs))
    const prefix = `m${String(markerNumber).padStart(2, '0')}_`
    const pattern = path.join(markersDir, `${prefix}%02d.png`)

    // MediaRecorder can stop advancing the timeline while a captured window is
    // occluded. Clamp marker seeks inside the real encoded duration so the pack
    // still gets usable frames instead of an empty burst.
    const seekMs = Math.min(timestampMs, Math.max(0, safeDurationMs - 40))
    const maxStartSec = Math.max(0, safeDurationMs / 1000 - 0.8)
    const startSec = Math.min(Math.max(0, seekMs / 1000 - 0.4), maxStartSec)

    const burstSeekArgs = accurateSeek
      ? ['-i', sourceVideo, '-ss', startSec.toFixed(3), '-t', '0.8']
      : ['-ss', startSec.toFixed(3), '-i', sourceVideo, '-t', '0.8']

    try {
      await ffmpeg(job.ffmpegPath, [
        ...burstSeekArgs,
        '-vf',
        "fps=6,scale='min(1280,iw)':-2",
        '-frames:v',
        '5',
        '-start_number',
        '1',
        pattern
      ])
    } catch {
      // Fall through to the single-frame fallback below.
    }

    let burstFrames = await listFrames(markersDir, prefix)

    if (burstFrames.length === 0) {
      // A marker at the very end (or a frozen captured window) can produce no
      // burst. Pull one still at the closest valid point instead.
      await removeMatching(markersDir, prefix)
      const stillSec = Math.min(
        Math.max(0, seekMs / 1000),
        Math.max(0, safeDurationMs / 1000 - 0.05)
      )
      try {
        if (accurateSeek) {
          await ffmpeg(job.ffmpegPath, [
            '-i',
            sourceVideo,
            '-ss',
            stillSec.toFixed(3),
            '-vf',
            "scale='min(1280,iw)':-2",
            '-frames:v',
            '1',
            '-start_number',
            '1',
            pattern
          ])
        } else {
          await ffmpeg(job.ffmpegPath, [
            '-ss',
            stillSec.toFixed(3),
            '-i',
            sourceVideo,
            '-vf',
            "scale='min(1280,iw)':-2",
            '-frames:v',
            '1',
            '-start_number',
            '1',
            pattern
          ])
        }
      } catch {
        // No still frame available; keep the marker with an empty frame list.
      }
      burstFrames = await listFrames(markersDir, prefix)
    }

    manifestMarkers.push({
      index: markerNumber,
      timestampMs: Math.round(timestampMs),
      label,
      frames: burstFrames.map((frame) => relativePath(path.dirname(markersDir), frame))
    })

    const percent = 75 + ((index + 1) / sorted.length) * 13
    report(
      'markers',
      percent,
      'Extracting flagged bursts…',
      `${index + 1}/${sorted.length} · ${label} @ ${(timestampMs / 1000).toFixed(2)}s`
    )
  }

  const total = manifestMarkers.reduce((sum, marker) => sum + marker.frames.length, 0)
  report('markers', 88, 'Flagged bursts extracted', `${total} micro-burst frames`)
  return manifestMarkers
}

async function buildContactSheet(
  job: ConversionJob,
  keyframesDir: string,
  keyframeCount: number,
  contactSheetPath: string,
  report: ReturnType<typeof createReporter>
): Promise<void> {
  if (keyframeCount < 1) {
    throw new Error('Cannot build a contact sheet without keyframes.')
  }

  const rows = Math.max(1, Math.ceil(keyframeCount / 3))
  report('contact-sheet', 90, 'Stitching contact sheet…', `${keyframeCount} frames in a 3×${rows} grid`)

  await ffmpeg(job.ffmpegPath, [
    '-framerate',
    '1',
    '-start_number',
    '1',
    '-i',
    path.join(keyframesDir, 'kf_%03d.png'),
    '-vf',
    `scale=480:-2:flags=lanczos,tile=3x${rows}:padding=10:margin=10:color=0x0a0a0c`,
    '-frames:v',
    '1',
    '-update',
    '1',
    '-q:v',
    '3',
    contactSheetPath
  ])

  const stat = await fs.promises.stat(contactSheetPath)
  if (stat.size < 1024) {
    throw new Error(`Contact sheet is unexpectedly small (${stat.size} bytes).`)
  }
  report('contact-sheet', 96, 'Contact sheet ready', `${Math.round(stat.size / 1024)} KB · ${rows} rows`)
}

function buildClipRecord(params: {
  id: string
  sessionId: string
  preset: PresetId
  folderPath: string
  manifest: Manifest
  manifestPath: string
  mp4Path?: string
  contactSheetPath?: string
  keyframePaths: string[]
  markerBursts: ClipMarkerBurst[]
  rawWebmPath?: string
}): ClipRecord {
  const manifest = params.manifest
  return {
    id: params.id,
    sessionId: params.sessionId,
    preset: params.preset,
    title: humanTitleForTarget(manifest.targetUrl),
    createdAt: manifest.createdAt,
    folderPath: params.folderPath,
    mp4Path: params.mp4Path,
    contactSheetPath: params.contactSheetPath,
    keyframePaths: params.keyframePaths,
    markerBursts: params.markerBursts,
    rawWebmPath: params.rawWebmPath,
    manifestPath: params.manifestPath,
    manifest,
    durationMs: manifest.durationMs,
    fps: manifest.fps,
    targetUrl: manifest.targetUrl,
    viewportTag: manifest.viewportTag,
    rawWebmBytes: manifest.metrics.rawWebmBytes,
    mp4Bytes: manifest.metrics.mp4Bytes,
    keyframeCount: manifest.metrics.keyframeCount,
    markerBurstFrameCount: manifest.metrics.markerBurstFrameCount
  }
}

export function clipFromManifest(folderPath: string, manifest: Manifest): ClipRecord {
  const manifestPath = path.join(folderPath, 'manifest.json')
  const mp4Path = manifest.files.mp4 ? path.join(folderPath, manifest.files.mp4) : undefined
  const contactSheetPath = manifest.files.contactSheet ? path.join(folderPath, manifest.files.contactSheet) : undefined
  const keyframePaths = manifest.files.keyframes.map((frame) => path.join(folderPath, frame))
  const markerBursts: ClipMarkerBurst[] = manifest.files.markers.map((marker) => ({
    index: marker.index,
    timestampMs: marker.timestampMs,
    label: marker.label,
    frames: marker.frames.map((frame) => path.join(folderPath, frame))
  }))

  return {
    id: path.basename(folderPath),
    sessionId: manifest.sessionId,
    preset: manifest.preset,
    title: humanTitleForTarget(manifest.targetUrl),
    createdAt: manifest.createdAt,
    folderPath,
    mp4Path: mp4Path && fs.existsSync(mp4Path) ? mp4Path : undefined,
    contactSheetPath:
      contactSheetPath && fs.existsSync(contactSheetPath) ? contactSheetPath : undefined,
    keyframePaths: keyframePaths.filter((frame) => fs.existsSync(frame)),
    markerBursts,
    manifestPath,
    manifest,
    durationMs: manifest.durationMs,
    fps: manifest.fps,
    targetUrl: manifest.targetUrl,
    viewportTag: manifest.viewportTag,
    rawWebmBytes: manifest.metrics.rawWebmBytes,
    mp4Bytes: manifest.metrics.mp4Bytes,
    keyframeCount: manifest.metrics.keyframeCount,
    markerBurstFrameCount: manifest.metrics.markerBurstFrameCount
  }
}

/**
 * The real conversion pipeline. No mock calls: every step spawns ffmpeg/ffprobe
 * and every output is validated before the raw WebM can be removed.
 */
export async function convertRecording(
  job: ConversionJob,
  progressListener?: ProgressListener
): Promise<ConversionResult> {
  const report = createReporter(job, progressListener)
  const now = job.now ?? new Date()
  const timestamp = formatLocalTimestamp(now)
  const slug = slugifyTarget(job.targetUrl)
  const baseName = `${timestamp}_${slug}`
  const rawStat = await fs.promises.stat(job.inputWebm)
  const rawWebmBytes = rawStat.size
  const outputDir = await ensureDir(job.outputDir)

  report('encoding', 2, 'Preparing conversion…', presetLabel(job.preset))

  const createdAt = now.toISOString()
  let folderPath = outputDir
  let mp4Path: string | undefined
  let contactSheetPath: string | undefined
  let manifestPath: string | undefined
  let keyframePaths: string[] = []
  let markerBursts: ClipMarkerBurst[] = []
  let rawWebmPath: string | undefined

  if (job.preset === 'mp4-clean') {
    const target = path.join(outputDir, `${baseName}.mp4`)
    mp4Path = await uniquePath(target)
    await encodeMp4(job, mp4Path, 20, report, 4, 92)
    if (!(await pathExists(mp4Path))) throw new Error('MP4 encoding finished but the output file is missing.')
    const stat = await fs.promises.stat(mp4Path)
    if (stat.size < 10 * 1024) throw new Error(`MP4 is unexpectedly small (${stat.size} bytes).`)

    if (!job.settings.autoDeleteRaw) {
      const rawDestination = await uniquePath(path.join(outputDir, `${path.parse(mp4Path).name}.raw.webm`))
      await moveFile(job.inputWebm, rawDestination)
      rawWebmPath = rawDestination
    } else {
      await fs.promises.rm(job.inputWebm, { force: true })
    }

    const clip: ClipRecord = {
      id: path.basename(mp4Path),
      sessionId: job.sessionId,
      preset: job.preset,
      title: humanTitleForTarget(job.targetUrl),
      createdAt,
      folderPath: outputDir,
      mp4Path,
      contactSheetPath: undefined,
      keyframePaths: [],
      markerBursts: [],
      rawWebmPath,
      manifestPath: undefined,
      manifest: undefined,
      durationMs: job.elapsedMs,
      fps: job.fps,
      targetUrl: job.targetUrl ?? '',
      viewportTag: job.viewportTag ?? '',
      rawWebmBytes,
      mp4Bytes: stat.size,
      keyframeCount: 0,
      markerBurstFrameCount: 0
    }
    report('complete', 100, 'MP4 ready', `${Math.round(stat.size / 1024)} KB · ${path.basename(mp4Path)}`)
    return { clip, folderPath: outputDir }
  }

  folderPath = await uniquePath(path.join(outputDir, baseName))
  await ensureDir(folderPath)
  const keyframesDir = await ensureDir(path.join(folderPath, 'keyframes'))
  const markersDir = await ensureDir(path.join(folderPath, 'markers'))
  const packMp4Path = path.join(folderPath, 'recording.mp4')
  const packContactSheetPath = path.join(folderPath, 'contact_sheet.jpg')

  let sourceVideo = job.inputWebm
  let sourceDurationMs = job.elapsedMs
  if (job.preset === 'ai-critique-pack') {
    await encodeMp4(job, packMp4Path, 23, report, 4, 56)
    sourceVideo = packMp4Path
    mp4Path = packMp4Path
    const probedDuration = await probeDurationMs(job.ffprobePath, packMp4Path)
    if (probedDuration > 0) sourceDurationMs = probedDuration
  } else {
    report('encoding', 12, 'Analyzing source capture…', 'No MP4 for this preset — extracting directly from WebM')
  }

  keyframePaths = await extractKeyframes(job, sourceVideo, keyframesDir, report)

  markerBursts = (
    await extractMarkerBursts(
      job,
      sourceVideo,
      markersDir,
      job.preset !== 'ai-critique-pack',
      sourceDurationMs,
      report
    )
  ).map((marker) => ({
    index: marker.index,
    timestampMs: marker.timestampMs,
    label: marker.label,
    frames: marker.frames.map((frame) => path.join(folderPath, frame))
  }))

  await buildContactSheet(job, keyframesDir, keyframePaths.length, packContactSheetPath, report)
  contactSheetPath = packContactSheetPath

  report('manifest', 97, 'Writing manifest…', 'manifest.json')

  const mp4Bytes = mp4Path && (await pathExists(mp4Path)) ? (await fs.promises.stat(mp4Path)).size : 0
  const markerBurstFrameCount = markerBursts.reduce((sum, marker) => sum + marker.frames.length, 0)

  const manifestData: Manifest = {
    schemaVersion: 1,
    app: 'VisionFrame',
    sessionId: job.sessionId,
    createdAt,
    targetUrl: job.targetUrl ?? '',
    viewportTag: job.viewportTag ?? '',
    durationMs: Math.max(0, Math.round(job.elapsedMs)),
    fps: job.fps > 0 ? job.fps : 30,
    preset: job.preset,
    files: {
      mp4: mp4Path ? relativePath(folderPath, mp4Path) : undefined,
      contactSheet: relativePath(folderPath, packContactSheetPath),
      keyframes: keyframePaths.map((frame) => relativePath(folderPath, frame)),
      markers: markerBursts.map((marker) => ({
        index: marker.index,
        timestampMs: marker.timestampMs,
        label: marker.label,
        frames: marker.frames.map((frame) => relativePath(folderPath, frame))
      }))
    },
    metrics: {
      rawWebmBytes,
      mp4Bytes,
      keyframeCount: keyframePaths.length,
      markerBurstFrameCount
    }
  }

  const validatedManifest = ManifestSchema.parse(manifestData)
  manifestPath = path.join(folderPath, 'manifest.json')
  await fs.promises.writeFile(manifestPath, `${JSON.stringify(validatedManifest, null, 2)}\n`, 'utf8')

  if (!job.settings.autoDeleteRaw) {
    const rawDestination = path.join(folderPath, 'raw.webm')
    await moveFile(job.inputWebm, rawDestination)
    rawWebmPath = rawDestination
  } else {
    await fs.promises.rm(job.inputWebm, { force: true })
  }

  const clip = buildClipRecord({
    id: path.basename(folderPath),
    sessionId: job.sessionId,
    preset: job.preset,
    folderPath,
    manifest: validatedManifest,
    manifestPath,
    mp4Path: mp4Path && fs.existsSync(mp4Path) ? mp4Path : undefined,
    contactSheetPath: fs.existsSync(packContactSheetPath) ? packContactSheetPath : undefined,
    keyframePaths,
    markerBursts,
    rawWebmPath
  })

  report(
    'complete',
    100,
    'AI Critique Pack ready',
    `${keyframePaths.length} keyframes · ${markerBurstFrameCount} marker frames`
  )

  return { clip, folderPath, manifestPath }
}

export type ConversionJobInput = Omit<ConversionJob, 'ffmpegPath' | 'ffprobePath'>

/**
 * Rebuilds the clip library from disk. AI packs are found via manifest.json;
 * standalone MP4 Clean captures are discovered directly in the output root.
 */
export async function scanLibrary(outputDir: string, ffprobePath: string): Promise<ClipRecord[]> {
  const clips: ClipRecord[] = []
  let entries: fs.Dirent[] = []
  try {
    entries = await fs.promises.readdir(outputDir, { withFileTypes: true })
  } catch {
    return []
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const fullPath = path.join(outputDir, entry.name)

    if (entry.isDirectory()) {
      const manifestPath = path.join(fullPath, 'manifest.json')
      try {
        const raw = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8')) as unknown
        const manifest = ManifestSchema.parse(raw)
        clips.push(clipFromManifest(fullPath, manifest))
      } catch {
        // Not a VisionFrame pack (or an incomplete one); leave it alone.
      }
      continue
    }

    if (entry.isFile() && entry.name.toLowerCase().endsWith('.mp4')) {
      try {
        const stat = await fs.promises.stat(fullPath)
        const durationMs = await probeDurationMs(ffprobePath, fullPath)
        const base = path.parse(entry.name).name
        const stripped = base.replace(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_/, '')
        clips.push({
          id: entry.name,
          sessionId: base,
          preset: 'mp4-clean',
          title: stripped.replace(/-/g, ' ') || 'MP4 capture',
          createdAt: stat.birthtime.toISOString(),
          folderPath: outputDir,
          mp4Path: fullPath,
          contactSheetPath: undefined,
          keyframePaths: [],
          markerBursts: [],
          rawWebmPath: undefined,
          manifestPath: undefined,
          manifest: undefined,
          durationMs,
          fps: 0,
          targetUrl: '',
          viewportTag: '',
          rawWebmBytes: 0,
          mp4Bytes: stat.size,
          keyframeCount: 0,
          markerBurstFrameCount: 0
        })
      } catch {
        // Unreadable file or ffprobe failure; skip it rather than breaking the library.
      }
    }
  }

  return clips.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
}

/**
 * Serial background worker: exactly one FFmpeg job at a time so the recorder
 * and the React UI stay responsive.
 */
export class ConversionQueue {
  private chain: Promise<void> = Promise.resolve()
  private pending = 0

  constructor(
    private readonly events: ConversionQueueEvents,
    private readonly binaries: { getFfmpegPath: () => string; getFfprobePath: () => string }
  ) {}

  get isBusy(): boolean {
    return this.pending > 0
  }

  get queueLength(): number {
    return this.pending
  }

  enqueue(job: ConversionJobInput): void {
    this.pending += 1
    this.events.onBusyChange?.(true)

    safeReport(this.events.onProgress, {
      jobId: job.jobId,
      sessionId: job.sessionId,
      preset: job.preset,
      stage: 'queued',
      percent: 0,
      message: this.pending > 1 ? 'Queued behind the active conversion…' : 'Preparing conversion…'
    })

    this.chain = this.chain.then(async () => {
      try {
        const result = await convertRecording(
          {
            ...job,
            ffmpegPath: this.binaries.getFfmpegPath(),
            ffprobePath: this.binaries.getFfprobePath()
          },
          this.events.onProgress
        )
        this.events.onCompleted({ clip: result.clip })
      } catch (error) {
        this.events.onError({
          progress: {
            jobId: job.jobId,
            sessionId: job.sessionId,
            preset: job.preset,
            stage: 'error',
            percent: 100,
            message: 'Conversion failed',
            detail: error instanceof Error ? error.message : String(error)
          }
        })
      } finally {
        this.pending = Math.max(0, this.pending - 1)
        this.events.onBusyChange?.(this.pending > 0)
      }
    })
  }
}
