import fs from 'node:fs'
import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'

/**
 * Rewrites a path inside app.asar to the mirrored app.asar.unpacked location.
 * Binaries can never be executed from inside an asar archive.
 */
export function rewriteAsarPath(rawPath: string): string {
  return rawPath.replace(/app\.asar(?=[\\/])/g, 'app.asar.unpacked')
}

function ensureExecutable(binaryPath: string): void {
  if (process.platform === 'win32') return
  try {
    fs.accessSync(binaryPath, fs.constants.X_OK)
  } catch {
    try {
      fs.chmodSync(binaryPath, 0o755)
      fs.accessSync(binaryPath, fs.constants.X_OK)
    } catch (error) {
      throw new Error(
        `Binary exists but is not executable and could not be chmod-ed: ${binaryPath} (${String(error)})`
      )
    }
  }
}

/**
 * Resolves a static binary path to something that is safe to spawn both in
 * development and inside an electron-builder packaged app.
 */
export function resolveBinaryPath(rawPath: string): string {
  if (!rawPath) {
    throw new Error('Cannot resolve an empty binary path.')
  }

  const rewritten = rewriteAsarPath(rawPath)

  if (fs.existsSync(rewritten)) {
    ensureExecutable(rewritten)
    return rewritten
  }

  // If the original path points into app.asar, never fall back to it: spawning
  // from inside the archive cannot work and would fail at runtime.
  if (rawPath !== rewritten) {
    throw new Error(
      `Expected unpacked binary at "${rewritten}" but it does not exist. Check asarUnpack in electron-builder.yml.`
    )
  }

  throw new Error(`Media binary not found at "${rawPath}". Run npm install to restore media dependencies.`)
}

function rawFfmpegPath(): string {
  if (!ffmpegStatic) {
    throw new Error('ffmpeg-static did not provide a binary path for this platform.')
  }
  return ffmpegStatic
}

export function getFfmpegPath(): string {
  return resolveBinaryPath(rawFfmpegPath())
}

export function getFfprobePath(): string {
  return resolveBinaryPath(ffprobeStatic.path)
}

export interface BinaryInspection {
  rawPath: string
  resolvedPath: string
  exists: boolean
  executable: boolean
  error?: string
}

export function inspectBinary(rawPath: string): BinaryInspection {
  const resolvedPath = rewriteAsarPath(rawPath)
  const exists = fs.existsSync(resolvedPath)
  let executable = false
  let error: string | undefined

  if (exists) {
    try {
      if (process.platform === 'win32') {
        fs.accessSync(resolvedPath, fs.constants.F_OK)
      } else {
        fs.accessSync(resolvedPath, fs.constants.X_OK)
      }
      executable = true
    } catch (accessError) {
      error = String(accessError)
    }
  } else {
    error = rawPath !== resolvedPath ? `Missing unpacked binary at ${resolvedPath}` : 'Binary not found'
  }

  return { rawPath, resolvedPath, exists, executable, error }
}

export function inspectFfmpeg(): BinaryInspection {
  try {
    return inspectBinary(rawFfmpegPath())
  } catch (error) {
    return {
      rawPath: '',
      resolvedPath: '',
      exists: false,
      executable: false,
      error: String(error)
    }
  }
}

export function inspectFfprobe(): BinaryInspection {
  try {
    return inspectBinary(ffprobeStatic.path)
  } catch (error) {
    return {
      rawPath: '',
      resolvedPath: '',
      exists: false,
      executable: false,
      error: String(error)
    }
  }
}
