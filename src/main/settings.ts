import { app } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AppSettings, SettingsSchema } from '../shared/ipc'
import { DEFAULT_PRESET } from '../shared/presets'

let cached: AppSettings | null = null

export function defaultOutputDir(): string {
  return path.join(os.homedir(), 'Videos', 'VisionFrame')
}

export function createDefaultSettings(): AppSettings {
  return {
    outputDir: defaultOutputDir(),
    preset: DEFAULT_PRESET,
    sceneSensitivity: 0.08,
    keyframeMode: 'scene',
    fixedFps: 2,
    maxKeyframes: 24,
    autoDeleteRaw: true,
    minimizeOnRecord: false,
    captureFps: 30,
    captureResolution: '1080p',
    micEnabled: false,
    systemAudio: false
  }
}

export function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'visionframe-settings.json')
}

function ensureDirectory(dir: string): string {
  const resolved = path.resolve(dir)
  fs.mkdirSync(resolved, { recursive: true })
  return resolved
}

function readFromDisk(): AppSettings {
  const defaults = createDefaultSettings()
  const file = getSettingsPath()

  if (!fs.existsSync(file)) {
    const settings = { ...defaults, outputDir: ensureDirectory(defaults.outputDir) }
    writeSettingsFile(settings)
    return settings
  }

  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    const merged = {
      ...defaults,
      ...(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {})
    }
    const result = SettingsSchema.safeParse(merged)
    if (!result.success) {
      // Salvage the output directory even if another field was corrupted.
      const rawOutputDir =
        parsed && typeof parsed === 'object' && typeof (parsed as { outputDir?: unknown }).outputDir === 'string'
          ? (parsed as { outputDir: string }).outputDir
          : defaults.outputDir
      const repaired: AppSettings = { ...defaults, outputDir: rawOutputDir }
      const validated = SettingsSchema.parse(repaired)
      validated.outputDir = ensureDirectory(validated.outputDir)
      writeSettingsFile(validated)
      return validated
    }

    const settings = result.data
    try {
      settings.outputDir = ensureDirectory(settings.outputDir)
    } catch {
      settings.outputDir = ensureDirectory(defaults.outputDir)
    }
    return settings
  } catch {
    const settings = { ...defaults, outputDir: ensureDirectory(defaults.outputDir) }
    try {
      writeSettingsFile(settings)
    } catch {
      // Read-only userData should not crash app startup.
    }
    return settings
  }
}

function writeSettingsFile(settings: AppSettings): void {
  const file = getSettingsPath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmpFile = `${file}.${process.pid}.tmp`
  const payload = `${JSON.stringify(settings, null, 2)}\n`
  fs.writeFileSync(tmpFile, payload, 'utf8')
  try {
    fs.renameSync(tmpFile, file)
  } catch (error) {
    try {
      fs.unlinkSync(tmpFile)
    } catch {
      // ignore cleanup failure
    }
    throw error
  }
}

export function getSettings(): AppSettings {
  if (!cached) {
    cached = readFromDisk()
  }
  return { ...cached }
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  const current = getSettings()
  const merged = { ...current, ...patch }
  const validated = SettingsSchema.parse(merged)
  validated.outputDir = ensureDirectory(validated.outputDir)
  writeSettingsFile(validated)
  cached = validated
  return { ...validated }
}

/** Ensures the configured output directory still exists (e.g. after user deleted it). */
export function ensureOutputDir(): string {
  const settings = getSettings()
  try {
    return ensureDirectory(settings.outputDir)
  } catch {
    const fallback = ensureDirectory(defaultOutputDir())
    cached = { ...settings, outputDir: fallback }
    return fallback
  }
}
