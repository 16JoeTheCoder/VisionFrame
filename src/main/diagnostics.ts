import { app } from 'electron'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  DiagnosticsReport,
  DoctorCheck,
  ShortcutRegistration
} from '../shared/ipc'
import { inspectFfmpeg, inspectFfprobe } from './binary'
import { detectWayland } from './capture'
import { ensureOutputDir } from './settings'
import { getUpdateState } from './updater'

let shortcutRegistrations: ShortcutRegistration[] = []
let protocolHealthy = false

export function setShortcutRegistrations(registrations: ShortcutRegistration[]): void {
  shortcutRegistrations = registrations
}

export function setMediaProtocolHealthy(healthy: boolean): void {
  protocolHealthy = healthy
}

function binaryVersion(binaryPath: string): { ok: boolean; version?: string; error?: string } {
  try {
    const result = spawnSync(binaryPath, ['-hide_banner', '-version'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000
    })
    if (result.error) {
      return { ok: false, error: result.error.message }
    }
    if (result.status !== 0) {
      return { ok: false, error: `Exited with ${String(result.status)}` }
    }
    const firstLine = `${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n')[0]?.trim()
    return { ok: true, version: firstLine }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function sessionType(): string {
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'darwin') return 'macos'
  return process.env.XDG_SESSION_TYPE || (detectWayland() ? 'wayland' : 'x11')
}

export async function runDiagnostics(): Promise<DiagnosticsReport> {
  const isWayland = detectWayland()
  const checks: DoctorCheck[] = []

  checks.push({
    id: 'platform',
    label: `Desktop session · ${sessionType()}`,
    status: 'pass',
    detail: `${process.platform} ${process.arch} · Electron ${process.versions.electron} · Node ${process.versions.node}`
  })

  if (isWayland) {
    const hasDisplay = Boolean(process.env.WAYLAND_DISPLAY)
    const hasDbus = Boolean(process.env.DBUS_SESSION_BUS_ADDRESS)
    checks.push({
      id: 'wayland-portal',
      label: 'Wayland screen portal',
      status: hasDisplay && hasDbus ? 'pass' : 'warn',
      detail: hasDisplay && hasDbus
        ? 'PipeWire capture will use xdg-desktop-portal. Recording starts with one system picker.'
        : 'WAYLAND_DISPLAY or DBUS_SESSION_BUS_ADDRESS is missing. The portal picker may not appear.'
    })
  } else {
    checks.push({
      id: 'pick',
      label: 'Capture picker',
      status: 'pass',
      detail:
        process.platform === 'win32'
          ? 'Native source thumbnails + Windows system-audio loopback are available.'
          : 'X11 source thumbnails are available. System audio is not supported on this platform.'
    })
  }

  const ffmpegInfo = inspectFfmpeg()
  const ffmpegVersion = ffmpegInfo.exists ? binaryVersion(ffmpegInfo.resolvedPath) : { ok: false }
  checks.push({
    id: 'ffmpeg',
    label: 'FFmpeg media engine',
    status: ffmpegInfo.exists && ffmpegInfo.executable && ffmpegVersion.ok ? 'pass' : 'fail',
    detail:
      ffmpegInfo.exists && ffmpegInfo.executable && ffmpegVersion.ok
        ? `${ffmpegVersion.version} · ${ffmpegInfo.resolvedPath}`
        : ffmpegInfo.error ?? ffmpegVersion.error ?? 'FFmpeg is missing or not executable.'
  })

  const ffprobeInfo = inspectFfprobe()
  const ffprobeVersion = ffprobeInfo.exists ? binaryVersion(ffprobeInfo.resolvedPath) : { ok: false }
  checks.push({
    id: 'ffprobe',
    label: 'FFprobe inspection',
    status: ffprobeInfo.exists && ffprobeInfo.executable && ffprobeVersion.ok ? 'pass' : 'fail',
    detail:
      ffprobeInfo.exists && ffprobeInfo.executable && ffprobeVersion.ok
        ? `${ffprobeVersion.version} · ${ffprobeInfo.resolvedPath}`
        : ffprobeInfo.error ?? ffprobeVersion.error ?? 'FFprobe is missing or not executable.'
  })

  try {
    const outputDir = ensureOutputDir()
    const probePath = path.join(outputDir, `.visionframe-doctor-${process.pid}.tmp`)
    fs.writeFileSync(probePath, 'ok', 'utf8')
    fs.unlinkSync(probePath)
    checks.push({
      id: 'output-dir',
      label: 'Output folder writable',
      status: 'pass',
      detail: outputDir
    })
  } catch (error) {
    checks.push({
      id: 'output-dir',
      label: 'Output folder writable',
      status: 'fail',
      detail: error instanceof Error ? error.message : String(error)
    })
  }

  const failedShortcuts = shortcutRegistrations.filter((shortcut) => !shortcut.registered)
  if (shortcutRegistrations.length === 0) {
    checks.push({
      id: 'shortcuts',
      label: 'Global shortcuts',
      status: 'warn',
      detail: 'Shortcut registration has not run yet.'
    })
  } else if (failedShortcuts.length > 0) {
    checks.push({
      id: 'shortcuts',
      label: 'Global shortcuts',
      status: 'warn',
      detail: `${failedShortcuts.map((shortcut) => shortcut.accelerator).join(', ')} unavailable. Use the tray menu instead.`
    })
  } else {
    checks.push({
      id: 'shortcuts',
      label: 'Global shortcuts',
      status: 'pass',
      detail: shortcutRegistrations.map((shortcut) => shortcut.accelerator).join(' · ')
    })
  }

  checks.push({
    id: 'media-protocol',
    label: 'Secure media protocol',
    status: protocolHealthy ? 'pass' : 'warn',
    detail: protocolHealthy
      ? 'visionframe-media:// is restricted to the configured output folder.'
      : 'The custom media protocol is not registered yet.'
  })

  const update = getUpdateState()
  checks.push({
    id: 'updater',
    label: 'Auto-updater',
    status: update.status === 'error' ? 'warn' : 'pass',
    detail: `v${app.getVersion()} · ${update.mode} mode · ${update.status}${
      update.error ? ` · ${update.error}` : ''
    }`
  })

  return {
    generatedAt: new Date().toISOString(),
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    sessionType: sessionType(),
    isWayland,
    checks
  }
}
