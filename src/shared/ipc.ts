import { z } from 'zod'

/**
 * Frozen IPC contract for VisionFrame.
 * Every channel name, request shape, and response shape used by main,
 * preload, and renderer is declared here.
 */
export const IPC = {
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  settingsChooseOutputDir: 'settings:choose-output-dir',

  captureEnvironment: 'capture:environment',
  captureListSources: 'capture:list-sources',
  captureStart: 'capture:start',
  captureChunk: 'capture:chunk',
  captureFinish: 'capture:finish',
  captureCancel: 'capture:cancel',
  captureFlag: 'capture:flag',
  captureTick: 'capture:tick',

  clipsList: 'clips:list',
  clipsCopyPrompt: 'clips:copy-prompt',
  clipsOpenFolder: 'clips:open-folder',
  clipsReveal: 'clips:reveal',

  diagnosticsRun: 'diagnostics:run',

  updaterCheck: 'updater:check',
  updaterInstall: 'updater:install',
  updaterGetState: 'updater:get-state',

  shellOpenExternal: 'shell:open-external',

  conversionProgress: 'conversion:progress',
  conversionCompleted: 'conversion:completed',
  updaterState: 'updater:state',
  trayAction: 'tray:action'
} as const

export type PresetId = 'ai-critique-pack' | 'mp4-clean' | 'keyframes-only'

export const PresetIdSchema = z.enum(['ai-critique-pack', 'mp4-clean', 'keyframes-only'])

export const PRESET_IDS: readonly PresetId[] = ['ai-critique-pack', 'mp4-clean', 'keyframes-only']

export type KeyframeMode = 'scene' | 'fps'
export type CaptureResolution = '720p' | '1080p' | 'native'
export type CaptureFps = 30 | 60

export const SettingsSchema = z.object({
  outputDir: z.string().min(1),
  preset: PresetIdSchema,
  sceneSensitivity: z.number().min(0.03).max(0.25),
  keyframeMode: z.enum(['scene', 'fps']),
  fixedFps: z.number().int().min(1).max(10),
  maxKeyframes: z.number().int().min(3).max(120),
  autoDeleteRaw: z.boolean(),
  minimizeOnRecord: z.boolean(),
  captureFps: z.union([z.literal(30), z.literal(60)]),
  captureResolution: z.enum(['720p', '1080p', 'native']),
  micEnabled: z.boolean(),
  systemAudio: z.boolean()
})

export type AppSettings = z.infer<typeof SettingsSchema>

export const MarkerManifestSchema = z.object({
  index: z.number().int().min(1),
  timestampMs: z.number().min(0),
  label: z.string(),
  frames: z.array(z.string())
})

export const ManifestSchema = z.object({
  schemaVersion: z.literal(1),
  app: z.literal('VisionFrame'),
  sessionId: z.string().min(1),
  createdAt: z.string().min(1),
  targetUrl: z.string(),
  viewportTag: z.string(),
  durationMs: z.number().min(0),
  fps: z.number().positive(),
  preset: PresetIdSchema,
  files: z.object({
    mp4: z.string().optional(),
    contactSheet: z.string().optional(),
    keyframes: z.array(z.string()),
    markers: z.array(MarkerManifestSchema)
  }),
  metrics: z.object({
    rawWebmBytes: z.number().min(0),
    mp4Bytes: z.number().min(0),
    keyframeCount: z.number().int().min(0),
    markerBurstFrameCount: z.number().int().min(0)
  })
})

export type Manifest = z.infer<typeof ManifestSchema>
export type MarkerManifest = z.infer<typeof MarkerManifestSchema>

export interface CaptureSource {
  id: string
  name: string
  thumbnailDataUrl: string
  displayId: string
  kind: 'screen' | 'window'
}

export interface CaptureEnvironment {
  platform: string
  isWayland: boolean
  sessionType: string
}

export interface SourceListResult extends CaptureEnvironment {
  sources: CaptureSource[]
  hint?: string
}

export interface CaptureStartRequest {
  sourceId?: string
  systemAudio: boolean
  micEnabled: boolean
  fps: CaptureFps
  resolution: CaptureResolution
  preset: PresetId
  targetUrl?: string
  viewportTag?: string
  sourceName?: string
}

export interface CaptureStartResult {
  sessionId: string
  webmPath: string
}

export interface CaptureChunkPayload {
  sessionId: string
  data: Uint8Array
}

export interface CaptureMarker {
  timestampMs: number
  label: string
}

export interface CaptureFlagPayload {
  sessionId: string
  marker: CaptureMarker
}

export interface CaptureTickPayload {
  sessionId: string
  elapsedMs: number
  paused: boolean
}

export interface CaptureFinishRequest {
  sessionId: string
  elapsedMs: number
  fps: number
  markers: CaptureMarker[]
  targetUrl?: string
  viewportTag?: string
  audio: boolean
}

export interface CaptureFinishResult {
  queued: boolean
}

export type TrayAction = 'flag' | 'toggle-pause' | 'stop' | 'toggle-recording'

export type ConversionStage =
  | 'queued'
  | 'encoding'
  | 'keyframes'
  | 'markers'
  | 'contact-sheet'
  | 'manifest'
  | 'finalizing'
  | 'complete'
  | 'error'

export interface ConversionProgress {
  jobId: string
  sessionId: string
  preset: PresetId
  stage: ConversionStage
  percent: number
  message: string
  detail?: string
}

export interface ClipMarkerBurst {
  index: number
  timestampMs: number
  label: string
  frames: string[]
}

export interface ClipRecord {
  id: string
  sessionId: string
  preset: PresetId
  title: string
  createdAt: string
  folderPath: string
  mp4Path?: string
  contactSheetPath?: string
  keyframePaths: string[]
  markerBursts: ClipMarkerBurst[]
  rawWebmPath?: string
  manifestPath?: string
  manifest?: Manifest
  durationMs: number
  fps: number
  targetUrl: string
  viewportTag: string
  rawWebmBytes: number
  mp4Bytes: number
  keyframeCount: number
  markerBurstFrameCount: number
}

export interface ConversionCompletedEvent {
  clip: ClipRecord
}

export interface ConversionErrorEvent {
  progress: ConversionProgress
}

export type DoctorStatus = 'pass' | 'warn' | 'fail'

export interface DoctorCheck {
  id: string
  label: string
  status: DoctorStatus
  detail: string
}

export interface DiagnosticsReport {
  generatedAt: string
  appVersion: string
  platform: string
  arch: string
  electronVersion: string
  nodeVersion: string
  sessionType: string
  isWayland: boolean
  checks: DoctorCheck[]
}

export interface ShortcutRegistration {
  accelerator: string
  action: TrayAction
  registered: boolean
  error?: string
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'not-available'
  | 'error'
  | 'disabled'

export type UpdateMode = 'auto' | 'manual'

export interface UpdateState {
  status: UpdateStatus
  mode: UpdateMode
  version?: string
  percent?: number
  releaseUrl?: string
  error?: string
  checkedAt?: string
}

export type Unsubscribe = () => void

export interface VisionFrameApi {
  platform: string
  versions: {
    app: string
    electron: string
    chrome: string
    node: string
  }
  settings: {
    get: () => Promise<AppSettings>
    update: (patch: Partial<AppSettings>) => Promise<AppSettings>
    chooseOutputDir: () => Promise<AppSettings | null>
  }
  capture: {
    environment: () => Promise<CaptureEnvironment>
    listSources: () => Promise<SourceListResult>
    start: (request: CaptureStartRequest) => Promise<CaptureStartResult>
    chunk: (payload: CaptureChunkPayload) => Promise<void>
    finish: (request: CaptureFinishRequest) => Promise<CaptureFinishResult>
    cancel: (sessionId: string) => Promise<void>
    markFlag: (payload: CaptureFlagPayload) => Promise<void>
    tick: (payload: CaptureTickPayload) => Promise<void>
    onTrayAction: (callback: (action: TrayAction) => void) => Unsubscribe
  }
  clips: {
    list: () => Promise<ClipRecord[]>
    copyPrompt: (clipId: string) => Promise<boolean>
    openFolder: (folderPath: string) => Promise<void>
    reveal: (targetPath: string) => Promise<void>
  }
  events: {
    onConversionProgress: (callback: (progress: ConversionProgress) => void) => Unsubscribe
    onConversionCompleted: (callback: (event: ConversionCompletedEvent) => void) => Unsubscribe
  }
  diagnostics: {
    run: () => Promise<DiagnosticsReport>
  }
  updater: {
    check: () => Promise<void>
    install: () => Promise<boolean>
    getState: () => Promise<UpdateState>
    onState: (callback: (state: UpdateState) => void) => Unsubscribe
  }
  shell: {
    openExternal: (url: string) => Promise<void>
  }
}
