import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { tsImport } from 'tsx/esm/api'
import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'

const KEEP = process.argv.includes('--keep')
const root = path.join(os.tmpdir(), `visionframe-verify-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`)
const inputWebm = path.join(root, 'input.webm')
const outputDir = path.join(root, 'out')

const ffmpegPath = /** @type {string} */ (ffmpegStatic)
const ffprobePath = /** @type {string} */ (ffprobeStatic.path)

function log(message) {
  console.log(`[verify] ${message}`)
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message)
  }
}

function runBinary(binary, args, label) {
  const result = spawnSync(binary, args, { encoding: 'utf8', windowsHide: true, timeout: 180_000 })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status}\n${result.stderr ?? ''}`)
  }
  return result
}

async function main() {
  assert(ffmpegPath && fs.existsSync(ffmpegPath), `ffmpeg-static binary missing at ${ffmpegPath}`)
  assert(ffprobePath && fs.existsSync(ffprobePath), `ffprobe-static binary missing at ${ffprobePath}`)

  fs.mkdirSync(root, { recursive: true })
  log(`workspace: ${root}`)
  log(`ffmpeg: ${ffmpegPath}`)
  log(`ffprobe: ${ffprobePath}`)

  const version = runBinary(ffmpegPath, ['-hide_banner', '-version'], 'ffmpeg -version')
  log(version.stdout.split('\n')[0])

  log('generating 4s synthetic 1280x720 WebM with real libvpx…')
  runBinary(
    ffmpegPath,
    [
      '-hide_banner',
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30',
      '-t',
      '4',
      '-c:v',
      'libvpx',
      '-b:v',
      '1M',
      '-an',
      inputWebm
    ],
    'synthetic WebM generation'
  )

  const inputBytes = fs.statSync(inputWebm).size
  assert(inputBytes > 20_000, `Synthetic WebM is unexpectedly small: ${inputBytes} bytes`)
  log(`synthetic WebM: ${(inputBytes / 1024).toFixed(1)} KB`)

  const { convertRecording } = await tsImport('../src/main/converter.ts', import.meta.url)
  const { ManifestSchema } = await tsImport('../src/shared/ipc.ts', import.meta.url)

  const stages = new Set()
  const result = await convertRecording(
    {
      jobId: 'verify-job',
      sessionId: 'verify-session',
      inputWebm,
      outputDir,
      preset: 'ai-critique-pack',
      elapsedMs: 4000,
      fps: 30,
      markers: [{ timestampMs: 2000, label: 'Synthetic glitch marker' }],
      targetUrl: 'http://localhost:3000/pricing',
      viewportTag: 'Desktop 1440p',
      settings: {
        sceneSensitivity: 0.08,
        keyframeMode: 'scene',
        fixedFps: 2,
        maxKeyframes: 24,
        autoDeleteRaw: true
      },
      ffmpegPath,
      ffprobePath
    },
    (progress) => {
      stages.add(progress.stage)
      log(`${progress.stage.padEnd(13)} ${String(progress.percent).padStart(3)}%  ${progress.message}${progress.detail ? ` — ${progress.detail}` : ''}`)
    }
  )

  const { clip } = result
  assert(clip.mp4Path, 'recording.mp4 path missing from clip')
  assert(fs.existsSync(clip.mp4Path), `recording.mp4 does not exist at ${clip.mp4Path}`)
  const mp4Bytes = fs.statSync(clip.mp4Path).size
  assert(mp4Bytes > 10 * 1024, `recording.mp4 is only ${mp4Bytes} bytes (expected > 10 KB)`)
  log(`recording.mp4: ${(mp4Bytes / 1024).toFixed(1)} KB`)

  assert(clip.keyframePaths.length >= 1, `Expected >= 1 keyframe, got ${clip.keyframePaths.length}`)
  for (const frame of clip.keyframePaths) {
    assert(fs.existsSync(frame), `Keyframe missing: ${frame}`)
  }
  log(`keyframes: ${clip.keyframePaths.length}`)

  const burstFrames = clip.markerBursts.flatMap((marker) => marker.frames)
  assert(burstFrames.length >= 3, `Expected >= 3 marked burst PNGs, got ${burstFrames.length}`)
  for (const frame of burstFrames) {
    assert(fs.existsSync(frame), `Marker frame missing: ${frame}`)
  }
  log(`marker burst frames: ${burstFrames.length} across ${clip.markerBursts.length} flag(s)`)

  assert(clip.contactSheetPath, 'contact_sheet.jpg path missing from clip')
  assert(fs.existsSync(clip.contactSheetPath), `contact sheet missing at ${clip.contactSheetPath}`)
  const sheetBytes = fs.statSync(clip.contactSheetPath).size
  assert(sheetBytes > 5 * 1024, `contact_sheet.jpg is only ${sheetBytes} bytes (expected > 5 KB)`)
  log(`contact_sheet.jpg: ${(sheetBytes / 1024).toFixed(1)} KB`)

  assert(clip.manifestPath, 'manifest.json path missing from clip')
  assert(fs.existsSync(clip.manifestPath), `manifest.json missing at ${clip.manifestPath}`)
  const manifestRaw = JSON.parse(fs.readFileSync(clip.manifestPath, 'utf8'))
  const parsedManifest = ManifestSchema.parse(manifestRaw)
  assert(parsedManifest.app === 'VisionFrame', 'Manifest app identity is wrong')
  assert(parsedManifest.preset === 'ai-critique-pack', 'Manifest preset should be ai-critique-pack')
  assert(parsedManifest.metrics.keyframeCount === clip.keyframePaths.length, 'Manifest keyframe count mismatch')
  assert(parsedManifest.metrics.markerBurstFrameCount >= 3, 'Manifest marker burst count too low')
  assert(parsedManifest.files.markers.length === 1, 'Manifest should contain exactly one marker group')
  assert(parsedManifest.files.markers[0].timestampMs === 2000, 'Manifest marker timestamp should be 2000ms')
  log('manifest.json parsed and matched ManifestSchema')

  assert(!fs.existsSync(inputWebm), 'Auto-delete should have removed the raw WebM after success')
  log('auto-delete raw WebM: verified')

  assert(result.folderPath.startsWith(outputDir), 'Clip folder was not created inside the output directory')
  assert(
    ['encoding', 'keyframes', 'markers', 'contact-sheet', 'manifest', 'complete'].every((stage) =>
      stages.has(stage)
    ),
    `Missing pipeline stages. Received: ${[...stages].join(', ')}`
  )
  log(`all stages observed: ${[...stages].join(' → ')}`)

  log('PASS — AI Critique Pack pipeline is functional')
  log(`output folder: ${result.folderPath}`)
  if (!KEEP) {
    fs.rmSync(root, { recursive: true, force: true })
  } else {
    log('kept workspace because --keep was passed')
  }
}

main().catch((error) => {
  console.error('[verify] FAIL')
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  console.error(`[verify] workspace retained for inspection: ${root}`)
  process.exitCode = 1
})
