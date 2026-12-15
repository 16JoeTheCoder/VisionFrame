import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { desktopCapturer } from 'electron'
import type { Session } from 'electron'
import {
  CaptureEnvironment,
  CaptureFinishRequest,
  CaptureFinishResult,
  CaptureMarker,
  CaptureStartRequest,
  CaptureStartResult,
  CaptureSource,
  PresetId,
  SourceListResult
} from '../shared/ipc'

export interface CapturePublicState {
  recording: boolean
  paused: boolean
  elapsedMs: number
  flagCount: number
  sessionId?: string
}

export interface FinishedCapture {
  sessionId: string
  webmPath: string
  outputDir: string
  preset: PresetId
  elapsedMs: number
  fps: number
  markers: CaptureMarker[]
  targetUrl: string
  viewportTag: string
  audio: boolean
  sourceName: string
  rawBytes: number
}

interface ActiveSession {
  id: string
  webmPath: string
  outputDir: string
  stream: fs.WriteStream
  bytes: number
  preset: PresetId
  sourceName: string
  targetUrl: string
  viewportTag: string
  markers: CaptureMarker[]
  elapsedMs: number
  paused: boolean
  streamFailed: Error | null
}

interface CaptureManagerOptions {
  getOutputDir: () => string
  onState: (state: CapturePublicState) => void
  onFinished: (capture: FinishedCapture) => void
}

export function detectWayland(): boolean {
  return (
    process.platform === 'linux' &&
    Boolean(process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland')
  )
}

function sessionType(): string {
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'darwin') return 'macos'
  return process.env.XDG_SESSION_TYPE || (detectWayland() ? 'wayland' : 'x11')
}

/**
 * Owns the temporary WebM write stream, marker list, and source selection for
 * one recording session. All disk writes are streamed chunk-by-chunk.
 */
export class CaptureManager {
  private active: ActiveSession | null = null
  private selectedSourceId: string | undefined
  private readonly isWayland: boolean

  constructor(private readonly options: CaptureManagerOptions) {
    this.isWayland = detectWayland()
  }

  get isActive(): boolean {
    return this.active !== null
  }

  get isPaused(): boolean {
    return this.active?.paused ?? false
  }

  get environment(): CaptureEnvironment {
    return {
      platform: process.platform,
      isWayland: this.isWayland,
      sessionType: sessionType()
    }
  }

  getState(): CapturePublicState {
    if (!this.active) return { recording: false, paused: false, elapsedMs: 0, flagCount: 0 }
    return {
      recording: true,
      paused: this.active.paused,
      elapsedMs: this.active.elapsedMs,
      flagCount: this.active.markers.length,
      sessionId: this.active.id
    }
  }

  /**
   * Wayland note: we intentionally never call getSources() to build a picker
   * grid. The only portal invocation is the one triggered by getDisplayMedia.
   */
  async listSources(): Promise<SourceListResult> {
    if (this.isWayland) {
      return {
        ...this.environment,
        sources: [],
        hint: 'Wayland uses the desktop portal. Click Start Recording and choose a screen or window in the system dialog.'
      }
    }

    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 360, height: 202 },
        fetchWindowIcons: false
      })

      const mapped: CaptureSource[] = sources.map((source) => ({
        id: source.id,
        name: source.name,
        displayId: source.display_id,
        kind: source.id.startsWith('screen:') ? 'screen' : 'window',
        thumbnailDataUrl: source.thumbnail.isEmpty() ? '' : source.thumbnail.toDataURL()
      }))

      return {
        ...this.environment,
        sources: mapped,
        hint:
          mapped.length === 0
            ? 'No sources were returned by the OS. Check screen-recording permissions and try again.'
            : undefined
      }
    } catch (error) {
      return {
        ...this.environment,
        sources: [],
        hint: `Could not enumerate capture sources: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  /**
   * Installs the single display-media handler. Windows/X11 grant the thumbnail
   * the user picked; Wayland defers to the system picker or the portal-backed
   * source list once.
   */
  installDisplayMediaHandler(session: Session): void {
    session.setDisplayMediaRequestHandler(
      async (request, callback) => {
        try {
          if (this.isWayland) {
            const sources = await desktopCapturer.getSources({
              types: ['screen', 'window'],
              thumbnailSize: { width: 0, height: 0 },
              fetchWindowIcons: false
            })
            const source =
              sources.find((candidate) => candidate.id.startsWith('screen:')) ?? sources[0]
            if (!source) {
              callback({})
              return
            }
            callback({ video: source })
            return
          }

          const sources = await desktopCapturer.getSources({
            types: ['screen', 'window'],
            thumbnailSize: { width: 0, height: 0 },
            fetchWindowIcons: false
          })

          const source =
            sources.find((candidate) => candidate.id === this.selectedSourceId) ??
            sources.find((candidate) => candidate.id.startsWith('screen:')) ??
            sources[0]

          if (!source) {
            callback({})
            return
          }

          // System audio loopback is only available on Windows. Everywhere else
          // the stream is gracefully video-only.
          if (request.audioRequested && process.platform === 'win32') {
            try {
              callback({ video: source, audio: 'loopback' })
              return
            } catch {
              // Fall through to a video-only grant rather than failing capture.
            }
          }
          callback({ video: source })
        } catch {
          callback({})
        }
      },
      { useSystemPicker: this.isWayland }
    )
  }

  async start(request: CaptureStartRequest): Promise<CaptureStartResult> {
    if (this.active) {
      throw new Error('A recording session is already active.')
    }

    const outputDir = path.resolve(this.options.getOutputDir())
    await fs.promises.mkdir(outputDir, { recursive: true })

    const sessionId = crypto.randomUUID()
    const webmPath = path.join(outputDir, `.tmp_${sessionId}.recording.webm`)
    const stream = fs.createWriteStream(webmPath, { flags: 'w' })

    const session: ActiveSession = {
      id: sessionId,
      webmPath,
      outputDir,
      stream,
      bytes: 0,
      preset: request.preset,
      sourceName: request.sourceName || (this.isWayland ? 'System portal' : 'Selected source'),
      targetUrl: request.targetUrl?.trim() ?? '',
      viewportTag: request.viewportTag?.trim() ?? '',
      markers: [],
      elapsedMs: 0,
      paused: false,
      streamFailed: null
    }

    stream.on('error', (error) => {
      session.streamFailed = error
    })

    await once(stream, 'open')
    this.active = session
    this.selectedSourceId = request.sourceId
    this.options.onState(this.getState())

    return { sessionId, webmPath }
  }

  async appendChunk(sessionId: string, data: Uint8Array): Promise<void> {
    const session = this.requireSession(sessionId)
    if (session.streamFailed) {
      throw new Error(`Recording write stream failed: ${session.streamFailed.message}`)
    }
    if (!data || data.byteLength === 0) return

    const buffer = Buffer.from(data)
    session.bytes += buffer.length

    if (!session.stream.write(buffer)) {
      await once(session.stream, 'drain')
    }
  }

  markFlag(sessionId: string, marker: CaptureMarker): void {
    const session = this.requireSession(sessionId)
    const label = marker.label.trim() || `Flag ${session.markers.length + 1}`
    session.markers.push({
      timestampMs: Math.max(0, Math.round(marker.timestampMs)),
      label
    })
    this.options.onState(this.getState())
  }

  tick(sessionId: string, elapsedMs: number, paused: boolean): void {
    if (!this.active || this.active.id !== sessionId) return
    this.active.elapsedMs = Math.max(0, Math.round(elapsedMs))
    this.active.paused = paused
    this.options.onState(this.getState())
  }

  async finish(request: CaptureFinishRequest): Promise<CaptureFinishResult> {
    const session = this.requireSession(request.sessionId)

    if (session.bytes === 0) {
      await this.cancel(request.sessionId)
      throw new Error('No media data was received. The capture could not be saved.')
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const onFinish = (): void => {
        if (settled) return
        settled = true
        resolve()
      }
      const onError = (error: Error): void => {
        if (settled) return
        settled = true
        reject(error)
      }
      session.stream.once('finish', onFinish)
      session.stream.once('error', onError)
      session.stream.end()
    })

    const rawBytes = session.bytes
    const markersFromRequest = (request.markers ?? [])
      .filter((marker) => Number.isFinite(marker.timestampMs))
      .map((marker, index) => ({
        timestampMs: Math.max(0, Math.round(marker.timestampMs)),
        label: marker.label.trim() || `Flag ${index + 1}`
      }))
      .sort((a, b) => a.timestampMs - b.timestampMs)
    const markers =
      markersFromRequest.length > 0
        ? markersFromRequest
        : [...session.markers].sort((a, b) => a.timestampMs - b.timestampMs)

    const finished: FinishedCapture = {
      sessionId: session.id,
      webmPath: session.webmPath,
      outputDir: session.outputDir,
      preset: session.preset,
      elapsedMs: Math.max(1, Math.round(request.elapsedMs)),
      fps: request.fps > 0 ? request.fps : 30,
      markers,
      targetUrl: (request.targetUrl ?? session.targetUrl ?? '').trim(),
      viewportTag: (request.viewportTag ?? session.viewportTag ?? '').trim(),
      audio: Boolean(request.audio),
      sourceName: session.sourceName,
      rawBytes
    }

    this.active = null
    this.options.onState(this.getState())
    this.options.onFinished(finished)

    return { queued: true }
  }

  async cancel(sessionId: string): Promise<void> {
    const session = this.active
    if (!session || session.id !== sessionId) return

    session.stream.destroy()
    this.active = null
    this.options.onState(this.getState())

    try {
      await fs.promises.rm(session.webmPath, { force: true })
    } catch {
      // Temp cleanup is best-effort.
    }
  }

  private requireSession(sessionId: string): ActiveSession {
    if (!this.active || this.active.id !== sessionId) {
      throw new Error('Recording session not found or already finalized.')
    }
    return this.active
  }
}
