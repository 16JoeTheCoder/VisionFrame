import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  screen,
  shell
} from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  AppSettings,
  CaptureChunkPayload,
  CaptureFinishRequest,
  CaptureFlagPayload,
  CaptureStartRequest,
  CaptureTickPayload,
  ClipRecord,
  DiagnosticsReport,
  IPC,
  ManifestSchema,
  ShortcutRegistration,
  TrayAction
} from '../shared/ipc'
import {
  buildAiCritiquePrompt,
  buildGenericAiPrompt,
  formatClock
} from '../shared/presets'
import { getFfmpegPath, getFfprobePath } from './binary'
import { CaptureManager, CapturePublicState, FinishedCapture } from './capture'
import {
  ConversionJobInput,
  ConversionQueue,
  scanLibrary
} from './converter'
import {
  runDiagnostics,
  setMediaProtocolHealthy,
  setShortcutRegistrations
} from './diagnostics'
import { ensureOutputDir, getSettings, updateSettings } from './settings'
import { checkForUpdates, getUpdateState, initUpdater, installUpdate, notifyBusyChanged } from './updater'

const APP_ID = 'com.joethecoder.visionframe'
const MEDIA_SCHEME = 'visionframe-media'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let trayState: CapturePublicState = { recording: false, paused: false, elapsedMs: 0, flagCount: 0 }
let lastCaptureState: CapturePublicState = { recording: false, paused: false, elapsedMs: 0, flagCount: 0 }
let capture: CaptureManager | null = null
let queue: ConversionQueue | null = null
let clipCache = new Map<string, ClipRecord>()
let shortcutRegistrations: ShortcutRegistration[] = []
let mediaProtocolRegistered = false
let quitting = false

protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true
    }
  }
])

function appIconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(app.getAppPath(), 'resources', 'icon.png')
}

function trayIcon(): Electron.NativeImage {
  try {
    const image = nativeImage.createFromPath(appIconPath())
    if (!image.isEmpty()) {
      return process.platform === 'win32' ? image.resize({ width: 18, height: 18 }) : image.resize({ width: 22, height: 22 })
    }
  } catch {
    // fall through to empty image
  }
  return nativeImage.createEmpty()
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function dispatchTrayAction(action: TrayAction): void {
  if (action === 'toggle-recording') {
    showMainWindow()
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC.trayAction, action)
  }
}

function updateTrayMenu(): void {
  if (!tray) return

  const recording = trayState.recording
  const statusLabel = recording
    ? `${trayState.paused ? '❚❚ Paused' : '● Recording'}  ${formatClock(trayState.elapsedMs)}${
        trayState.flagCount > 0 ? `  ·  ${trayState.flagCount} flag${trayState.flagCount === 1 ? '' : 's'}` : ''
      }`
    : 'Ready to record'

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: statusLabel,
      enabled: false
    },
    { type: 'separator' },
    {
      label: 'Flag Animation Moment',
      accelerator: 'CommandOrControl+Shift+M',
      enabled: recording,
      click: () => dispatchTrayAction('flag')
    },
    {
      label: trayState.paused ? 'Resume Recording' : 'Pause Recording',
      accelerator: recording ? 'CommandOrControl+Shift+P' : undefined,
      enabled: recording,
      click: () => dispatchTrayAction('toggle-pause')
    },
    {
      label: 'Stop & Convert',
      enabled: recording,
      click: () => dispatchTrayAction('stop')
    },
    ...(!recording
      ? [
          {
            label: 'Start Recording',
            accelerator: 'CommandOrControl+Shift+R',
            click: (): void => dispatchTrayAction('toggle-recording')
          } satisfies Electron.MenuItemConstructorOptions
        ]
      : []),
    { type: 'separator' },
    {
      label: 'Show VisionFrame',
      click: () => showMainWindow()
    },
    {
      label: 'Quit VisionFrame',
      click: () => {
        quitting = true
        app.quit()
      }
    }
  ]

  tray.setContextMenu(Menu.buildFromTemplate(template))
  tray.setToolTip(recording ? `VisionFrame — ${statusLabel}` : 'VisionFrame — Ready')
}

function bindTray(): void {
  try {
    tray = new Tray(trayIcon())
    tray.setToolTip('VisionFrame — Ready')
    tray.on('click', () => showMainWindow())
    updateTrayMenu()
  } catch {
    tray = null
  }
}

function registerShortcuts(): void {
  globalShortcut.unregisterAll()
  const bindings: Array<{ accelerator: string; action: TrayAction }> = [
    { accelerator: 'CommandOrControl+Shift+M', action: 'flag' },
    { accelerator: 'CommandOrControl+Shift+R', action: 'toggle-recording' }
  ]

  shortcutRegistrations = bindings.map((binding) => {
    try {
      const registered = globalShortcut.register(binding.accelerator, () => {
        dispatchTrayAction(binding.action)
      })
      return {
        accelerator: binding.accelerator,
        action: binding.action,
        registered,
        error: registered ? undefined : 'The accelerator is already in use by another application.'
      }
    } catch (error) {
      return {
        accelerator: binding.accelerator,
        action: binding.action,
        registered: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  setShortcutRegistrations(shortcutRegistrations)
}

function isBusy(): boolean {
  return Boolean(capture?.isActive || queue?.isBusy)
}

function refreshBusyState(): void {
  try {
    notifyBusyChanged()
  } catch {
    // updater may not be initialized yet
  }
}

function handleCaptureState(state: CapturePublicState): void {
  const startedNow = state.recording && !lastCaptureState.recording
  lastCaptureState = state
  trayState = state
  updateTrayMenu()
  refreshBusyState()

  if (startedNow && mainWindow && !mainWindow.isDestroyed()) {
    try {
      if (getSettings().minimizeOnRecord) mainWindow.minimize()
    } catch {
      // ignore
    }
  }
}

function enqueueConversion(finished: FinishedCapture): void {
  if (!queue) return
  const settings = getSettings()
  const job: ConversionJobInput = {
    jobId: crypto.randomUUID(),
    sessionId: finished.sessionId,
    inputWebm: finished.webmPath,
    outputDir: finished.outputDir,
    preset: finished.preset,
    elapsedMs: finished.elapsedMs,
    fps: finished.fps,
    markers: finished.markers,
    targetUrl: finished.targetUrl,
    viewportTag: finished.viewportTag,
    settings: {
      sceneSensitivity: settings.sceneSensitivity,
      keyframeMode: settings.keyframeMode,
      fixedFps: settings.fixedFps,
      maxKeyframes: settings.maxKeyframes,
      autoDeleteRaw: settings.autoDeleteRaw
    }
  }
  queue.enqueue(job)
  refreshBusyState()
}

async function ffprobePathSafe(): Promise<string> {
  try {
    return getFfprobePath()
  } catch {
    return ''
  }
}

async function refreshClipCache(): Promise<ClipRecord[]> {
  const outputDir = ensureOutputDir()
  const ffprobePath = await ffprobePathSafe()
  const clips = await scanLibrary(outputDir, ffprobePath)
  clipCache = new Map(clips.map((clip) => [clip.id, clip]))
  return clips
}

async function realOutputDir(): Promise<string> {
  return fs.promises.realpath(ensureOutputDir())
}

async function isInsideOutput(targetPath: string): Promise<boolean> {
  try {
    const base = await realOutputDir()
    const target = await fs.promises.realpath(targetPath)
    const relative = path.relative(base, target)
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
  } catch {
    return false
  }
}

function registerMediaProtocol(): void {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const requestedPath = url.searchParams.get('p')
      if (!requestedPath) {
        return new Response('Missing media path', { status: 400 })
      }

      const base = await realOutputDir()
      const target = await fs.promises.realpath(requestedPath)
      const relative = path.relative(base, target)
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        return new Response('Forbidden', { status: 403 })
      }

      const stat = await fs.promises.stat(target)
      if (!stat.isFile()) {
        return new Response('Not found', { status: 404 })
      }

      return net.fetch(pathToFileURL(target).toString())
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
  mediaProtocolRegistered = true
  setMediaProtocolHealthy(true)
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC.settingsGet, () => getSettings())

  ipcMain.handle(IPC.settingsUpdate, (_event, patch: Partial<AppSettings>) => {
    const next = updateSettings(patch)
    if (patch.outputDir) {
      void refreshClipCache()
    }
    return next
  })

  ipcMain.handle(IPC.settingsChooseOutputDir, async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Choose VisionFrame output folder',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: getSettings().outputDir
    }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)

    if (result.canceled || !result.filePaths[0]) return null
    const next = updateSettings({ outputDir: result.filePaths[0] })
    await refreshClipCache()
    return next
  })

  ipcMain.handle(IPC.captureEnvironment, () => capture?.environment ?? { platform: process.platform, isWayland: false, sessionType: 'unknown' })

  ipcMain.handle(IPC.captureListSources, async () => {
    if (!capture) throw new Error('Capture engine is not ready.')
    return capture.listSources()
  })

  ipcMain.handle(IPC.captureStart, async (_event, request: CaptureStartRequest) => {
    if (!capture) throw new Error('Capture engine is not ready.')
    const result = await capture.start(request)
    refreshBusyState()
    return result
  })

  ipcMain.handle(IPC.captureChunk, async (_event, payload: CaptureChunkPayload) => {
    if (!capture) throw new Error('Capture engine is not ready.')
    if (!payload || typeof payload.sessionId !== 'string' || !(payload.data instanceof Uint8Array)) {
      throw new Error('Malformed recording chunk.')
    }
    await capture.appendChunk(payload.sessionId, payload.data)
  })

  ipcMain.handle(IPC.captureFinish, async (_event, request: CaptureFinishRequest) => {
    if (!capture) throw new Error('Capture engine is not ready.')
    const result = await capture.finish(request)
    refreshBusyState()
    return result
  })

  ipcMain.handle(IPC.captureCancel, async (_event, sessionId: string) => {
    if (!capture) return
    await capture.cancel(sessionId)
    refreshBusyState()
  })

  ipcMain.handle(IPC.captureFlag, async (_event, payload: CaptureFlagPayload) => {
    if (!capture) return
    capture.markFlag(payload.sessionId, payload.marker)
  })

  ipcMain.handle(IPC.captureTick, async (_event, payload: CaptureTickPayload) => {
    if (!capture) return
    capture.tick(payload.sessionId, payload.elapsedMs, payload.paused)
  })

  ipcMain.handle(IPC.clipsList, async () => refreshClipCache())

  ipcMain.handle(IPC.clipsCopyPrompt, async (_event, clipId: string) => {
    let clip = clipCache.get(clipId)
    if (!clip) {
      const clips = await refreshClipCache()
      clip = clips.find((candidate) => candidate.id === clipId)
    }
    if (!clip) throw new Error('Clip not found in the output folder.')

    let prompt: string
    if (clip.manifestPath && fs.existsSync(clip.manifestPath)) {
      const raw = JSON.parse(await fs.promises.readFile(clip.manifestPath, 'utf8')) as unknown
      const manifest = ManifestSchema.parse(raw)
      prompt = buildAiCritiquePrompt(manifest, clip.folderPath)
    } else if (clip.mp4Path) {
      prompt = buildGenericAiPrompt(clip.mp4Path, clip.folderPath)
    } else {
      throw new Error('This clip has no AI prompt assets.')
    }

    clipboard.writeText(prompt)
    return true
  })

  ipcMain.handle(IPC.clipsOpenFolder, async (_event, folderPath: string) => {
    if (!(await isInsideOutput(folderPath))) throw new Error('Folder is outside the VisionFrame output directory.')
    const result = await shell.openPath(folderPath)
    if (result) throw new Error(result)
  })

  ipcMain.handle(IPC.clipsReveal, async (_event, targetPath: string) => {
    if (!(await isInsideOutput(targetPath))) throw new Error('File is outside the VisionFrame output directory.')
    shell.showItemInFolder(targetPath)
  })

  ipcMain.handle(IPC.diagnosticsRun, async (): Promise<DiagnosticsReport> => {
    setMediaProtocolHealthy(mediaProtocolRegistered)
    return runDiagnostics()
  })

  ipcMain.handle(IPC.updaterCheck, async () => {
    await checkForUpdates(true)
  })

  ipcMain.handle(IPC.updaterGetState, () => getUpdateState())

  ipcMain.handle(IPC.updaterInstall, async () => installUpdate())

  ipcMain.handle(IPC.shellOpenExternal, async (_event, url: string) => {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Only http(s) links can be opened.')
    }
    await shell.openExternal(parsed.toString())
  })
}

function createWindow(): void {
  const workArea = screen.getPrimaryDisplay().workAreaSize
  const width = Math.min(1480, Math.max(1024, workArea.width - 32))
  const height = Math.min(940, Math.max(600, workArea.height - 32))

  const chrome: Electron.BrowserWindowConstructorOptions =
    process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#09090B',
            symbolColor: '#A1A1AA',
            height: 40
          }
        }
      : process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset' }
        : {}

  const window = new BrowserWindow({
    width,
    height,
    minWidth: 1024,
    minHeight: 600,
    show: false,
    backgroundColor: '#09090B',
    title: 'VisionFrame',
    icon: appIconPath(),
    autoHideMenuBar: true,
    ...chrome,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })

  mainWindow = window

  window.once('ready-to-show', () => {
    window.show()
  })

  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        void shell.openExternal(parsed.toString())
      }
    } catch {
      // ignore malformed URLs
    }
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    const current = window.webContents.getURL()
    if (url !== current) event.preventDefault()
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void window.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

async function bootstrap(): Promise<void> {
  nativeTheme.themeSource = 'dark'
  app.setAppUserModelId(APP_ID)
  process.env.VISIONFRAME_APP_VERSION = app.getVersion()
  ensureOutputDir()

  capture = new CaptureManager({
    getOutputDir: () => getSettings().outputDir,
    onState: handleCaptureState,
    onFinished: enqueueConversion
  })

  queue = new ConversionQueue(
    {
      onProgress: (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC.conversionProgress, progress)
        }
      },
      onCompleted: (event) => {
        clipCache.set(event.clip.id, event.clip)
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC.conversionCompleted, event)
        }
        refreshBusyState()
      },
      onError: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC.conversionProgress, event.progress)
        }
        refreshBusyState()
      },
      onBusyChange: () => refreshBusyState()
    },
    {
      getFfmpegPath,
      getFfprobePath
    }
  )

  registerMediaProtocol()
  createWindow()

  if (mainWindow) {
    capture.installDisplayMediaHandler(mainWindow.webContents.session)
    initUpdater(mainWindow, isBusy)
  }

  registerIpcHandlers()
  bindTray()
  registerShortcuts()

  void refreshClipCache()
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  quitting = true
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    await bootstrap()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
        if (mainWindow && capture) {
          capture.installDisplayMediaHandler(mainWindow.webContents.session)
          initUpdater(mainWindow, isBusy)
        }
      } else {
        showMainWindow()
      }
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || quitting) {
    app.quit()
  }
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})

app.on('before-quit', () => {
  quitting = true
})
