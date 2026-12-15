import { app, BrowserWindow, net, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import log from 'electron-log/main'
import fs from 'node:fs'
import path from 'node:path'
import semver from 'semver'
import { IPC, UpdateMode, UpdateState } from '../shared/ipc'

const REPO_API = 'https://api.github.com/repos/16JoeTheCoder/VisionFrame/releases/latest'
const RELEASE_PAGE = 'https://github.com/16JoeTheCoder/VisionFrame/releases'

interface GitHubRelease {
  tag_name?: string
  html_url?: string
  message?: string
}

let window: BrowserWindow | null = null
let busyProvider: () => boolean = () => false
let lastBusy = false
let initialized = false
let checking = false

let state: UpdateState = {
  status: 'idle',
  mode: 'auto'
}

function updaterMode(): UpdateMode {
  if (!app.isPackaged) return 'manual'
  // `electron-builder --dir` produces a runnable app without app-update.yml.
  // Fall back to the GitHub release page instead of surfacing a missing-file error.
  const updateMetadata = path.join(process.resourcesPath, 'app-update.yml')
  if (!fs.existsSync(updateMetadata)) return 'manual'
  if (process.platform === 'win32') {
    // electron-builder exposes this env var only for the portable target.
    return process.env.PORTABLE_EXECUTABLE_DIR ? 'manual' : 'auto'
  }
  if (process.platform === 'linux') {
    return process.env.APPIMAGE ? 'auto' : 'manual'
  }
  return 'manual'
}

function releaseUrlFor(version?: string): string {
  return version ? `https://github.com/16JoeTheCoder/VisionFrame/releases/tag/v${version.replace(/^v/, '')}` : RELEASE_PAGE
}

function isWindowAlive(): boolean {
  return Boolean(window && !window.isDestroyed())
}

function broadcast(): void {
  if (!isWindowAlive() || !window) return
  window.webContents.send(IPC.updaterState, state)
}

function publish(next: Partial<UpdateState>): void {
  state = {
    ...state,
    ...next,
    checkedAt: next.checkedAt ?? new Date().toISOString()
  }

  // Never pop an update banner over an active recording or conversion. We keep
  // the newest state in memory and flush it as soon as the app is idle.
  if (busyProvider()) {
    lastBusy = true
    return
  }
  lastBusy = false
  broadcast()
}

/** Called by the main process whenever recording/conversion busy state changes. */
export function notifyBusyChanged(): void {
  const busy = busyProvider()
  if (!busy && lastBusy) {
    lastBusy = false
    broadcast()
  } else if (busy) {
    lastBusy = true
  }
}

export function getUpdateState(): UpdateState {
  return { ...state }
}

function compareVersions(remoteTag: string): boolean {
  const remote = semver.valid(semver.clean(remoteTag.replace(/^v/i, '')))
  const local = semver.valid(semver.clean(app.getVersion()))
  if (!remote || !local) return false
  return semver.gt(remote, local)
}

async function checkGitHubFallback(manual: boolean): Promise<void> {
  publish({ status: 'checking', mode: 'manual', error: undefined })
  try {
    const response = await net.fetch(REPO_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `VisionFrame/${app.getVersion()}`
      }
    })

    if (response.status === 404) {
      publish({ status: 'not-available', mode: 'manual', error: undefined })
      return
    }

    if (!response.ok) {
      throw new Error(`GitHub release check failed (${response.status} ${response.statusText})`)
    }

    const release = (await response.json()) as GitHubRelease
    const tag = release.tag_name ?? ''
    if (!tag) {
      publish({ status: 'not-available', mode: 'manual', error: undefined })
      return
    }

    if (compareVersions(tag)) {
      const version = tag.replace(/^v/i, '')
      publish({
        status: 'available',
        mode: 'manual',
        version,
        percent: 0,
        releaseUrl: release.html_url || releaseUrlFor(version),
        error: undefined
      })
      if (manual) {
        log.info(`[updater] manual GitHub release found: ${version}`)
      }
    } else {
      publish({ status: 'not-available', mode: 'manual', error: undefined })
    }
  } catch (error) {
    publish({
      status: 'error',
      mode: 'manual',
      error: error instanceof Error ? error.message : String(error)
    })
  }
}

function wireAutoUpdater(): void {
  autoUpdater.logger = log
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    publish({ status: 'checking', mode: 'auto', error: undefined })
  })

  autoUpdater.on('update-available', (info) => {
    publish({
      status: 'available',
      mode: 'auto',
      version: info.version,
      percent: 0,
      releaseUrl: releaseUrlFor(info.version),
      error: undefined
    })
  })

  autoUpdater.on('download-progress', (progress) => {
    publish({
      status: 'downloading',
      mode: 'auto',
      percent: Math.min(100, Math.max(0, Math.round(progress.percent)))
    })
  })

  autoUpdater.on('update-downloaded', (info) => {
    publish({
      status: 'downloaded',
      mode: 'auto',
      version: info.version,
      percent: 100,
      releaseUrl: releaseUrlFor(info.version),
      error: undefined
    })
  })

  autoUpdater.on('update-not-available', () => {
    publish({ status: 'not-available', mode: 'auto', error: undefined })
  })

  autoUpdater.on('error', (error) => {
    publish({
      status: 'error',
      mode: 'auto',
      error: error instanceof Error ? error.message : String(error)
    })
  })
}

export function initUpdater(win: BrowserWindow, isBusy: () => boolean): void {
  window = win
  busyProvider = isBusy
  lastBusy = isBusy()
  state = { ...state, mode: updaterMode() }

  if (!initialized) {
    initialized = true
    log.transports.file.level = 'info'
    try {
      log.initialize()
    } catch {
      // logging is best-effort
    }

    if (updaterMode() === 'auto') {
      wireAutoUpdater()
    }
  }

  setTimeout(() => {
    void checkForUpdates(false)
  }, 5000)
}

export async function checkForUpdates(manual: boolean): Promise<void> {
  if (checking) return
  checking = true
  try {
    const mode = updaterMode()
    state = { ...state, mode }

    if (mode === 'auto' && app.isPackaged) {
      publish({ status: 'checking', mode, error: undefined })
      try {
        await autoUpdater.checkForUpdates()
      } catch (error) {
        publish({
          status: 'error',
          mode,
          error: error instanceof Error ? error.message : String(error)
        })
      }
      return
    }

    // Linux .deb / Windows portable / development: compare the GitHub release
    // directly and hand the user the release page.
    await checkGitHubFallback(manual)
  } finally {
    checking = false
  }
}

export async function installUpdate(): Promise<boolean> {
  if (busyProvider()) return false

  if (state.status === 'downloaded') {
    log.info('[updater] restarting to install update')
    setImmediate(() => {
      autoUpdater.quitAndInstall(false, true)
    })
    return true
  }

  if (state.status === 'available' && state.releaseUrl) {
    await shell.openExternal(state.releaseUrl)
    return true
  }

  return false
}
