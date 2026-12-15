import { contextBridge, ipcRenderer } from 'electron'
import {
  AppSettings,
  CaptureChunkPayload,
  CaptureEnvironment,
  CaptureFinishRequest,
  CaptureFinishResult,
  CaptureFlagPayload,
  CaptureStartRequest,
  CaptureStartResult,
  CaptureTickPayload,
  ClipRecord,
  ConversionCompletedEvent,
  ConversionProgress,
  DiagnosticsReport,
  IPC,
  SourceListResult,
  TrayAction,
  UpdateState,
  VisionFrameApi
} from '../shared/ipc'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => {
    callback(payload)
  }
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const api: VisionFrameApi = {
  platform: process.platform,
  versions: {
    app: process.env.VISIONFRAME_APP_VERSION ?? '0.1.0',
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? ''
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet) as Promise<AppSettings>,
    update: (patch) => ipcRenderer.invoke(IPC.settingsUpdate, patch) as Promise<AppSettings>,
    chooseOutputDir: () => ipcRenderer.invoke(IPC.settingsChooseOutputDir) as Promise<AppSettings | null>
  },
  capture: {
    environment: () => ipcRenderer.invoke(IPC.captureEnvironment) as Promise<CaptureEnvironment>,
    listSources: () => ipcRenderer.invoke(IPC.captureListSources) as Promise<SourceListResult>,
    start: (request: CaptureStartRequest) =>
      ipcRenderer.invoke(IPC.captureStart, request) as Promise<CaptureStartResult>,
    chunk: (payload: CaptureChunkPayload) => ipcRenderer.invoke(IPC.captureChunk, payload) as Promise<void>,
    finish: (request: CaptureFinishRequest) =>
      ipcRenderer.invoke(IPC.captureFinish, request) as Promise<CaptureFinishResult>,
    cancel: (sessionId: string) => ipcRenderer.invoke(IPC.captureCancel, sessionId) as Promise<void>,
    markFlag: (payload: CaptureFlagPayload) => ipcRenderer.invoke(IPC.captureFlag, payload) as Promise<void>,
    tick: (payload: CaptureTickPayload) => ipcRenderer.invoke(IPC.captureTick, payload) as Promise<void>,
    onTrayAction: (callback: (action: TrayAction) => void) => subscribe<TrayAction>(IPC.trayAction, callback)
  },
  clips: {
    list: () => ipcRenderer.invoke(IPC.clipsList) as Promise<ClipRecord[]>,
    copyPrompt: (clipId: string) => ipcRenderer.invoke(IPC.clipsCopyPrompt, clipId) as Promise<boolean>,
    openFolder: (folderPath: string) => ipcRenderer.invoke(IPC.clipsOpenFolder, folderPath) as Promise<void>,
    reveal: (targetPath: string) => ipcRenderer.invoke(IPC.clipsReveal, targetPath) as Promise<void>
  },
  events: {
    onConversionProgress: (callback: (progress: ConversionProgress) => void) =>
      subscribe<ConversionProgress>(IPC.conversionProgress, callback),
    onConversionCompleted: (callback: (event: ConversionCompletedEvent) => void) =>
      subscribe<ConversionCompletedEvent>(IPC.conversionCompleted, callback)
  },
  diagnostics: {
    run: () => ipcRenderer.invoke(IPC.diagnosticsRun) as Promise<DiagnosticsReport>
  },
  updater: {
    check: () => ipcRenderer.invoke(IPC.updaterCheck) as Promise<void>,
    install: () => ipcRenderer.invoke(IPC.updaterInstall) as Promise<boolean>,
    getState: () => ipcRenderer.invoke(IPC.updaterGetState) as Promise<UpdateState>,
    onState: (callback: (state: UpdateState) => void) => subscribe<UpdateState>(IPC.updaterState, callback)
  },
  shell: {
    openExternal: (url: string) => ipcRenderer.invoke(IPC.shellOpenExternal, url) as Promise<void>
  }
}

contextBridge.exposeInMainWorld('visionFrame', api)
