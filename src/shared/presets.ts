import type { Manifest, PresetId } from './ipc'

export interface PresetDefinition {
  id: PresetId
  label: string
  shortLabel: string
  description: string
}

/** Canonical conversion presets. Changing ids here is a breaking manifest change. */
export const PRESETS: readonly PresetDefinition[] = [
  {
    id: 'ai-critique-pack',
    label: 'AI Critique Pack',
    shortLabel: 'AI Pack',
    description:
      '720p MP4, smart keyframes, flagged micro-bursts, contact sheet, and a manifest — everything an AI reviewer needs.'
  },
  {
    id: 'mp4-clean',
    label: 'MP4 Clean',
    shortLabel: 'MP4',
    description: 'A single high-clarity H.264 MP4 saved directly in the output folder.'
  },
  {
    id: 'keyframes-only',
    label: 'Keyframes Only',
    shortLabel: 'Frames',
    description: 'Keyframes, flagged bursts, contact sheet, and manifest without the full MP4.'
  }
] as const

export const DEFAULT_PRESET: PresetId = 'ai-critique-pack'

export const VIEWPORT_TAGS = ['Desktop 1440p', 'Laptop 1280p', 'Mobile 390px'] as const

export function presetLabel(id: PresetId): string {
  return PRESETS.find((preset) => preset.id === id)?.label ?? 'AI Critique Pack'
}

export function formatLocalTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
  ].join('_')
}

export function slugifyTarget(targetUrl?: string | null): string {
  const raw = (targetUrl ?? '').trim()
  if (!raw) return 'capture'

  let candidate = raw
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
    candidate = `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`
  } catch {
    // Keep the raw text; it is still useful as a human label.
  }

  const slug = candidate
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48)
    .replace(/-+$/g, '')

  return slug || 'capture'
}

export function humanTitleForTarget(targetUrl?: string | null): string {
  const raw = (targetUrl ?? '').trim()
  if (!raw) return 'Untitled capture'
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
    const path = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.hostname}${path}`
  } catch {
    return raw
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const precision = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(precision)} ${units[unit]}`
}

export function formatClock(ms: number): string {
  const safe = Math.max(0, ms)
  const totalSeconds = Math.floor(safe / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const tenths = Math.floor((safe % 1000) / 100)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const base = hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
  return `${base}.${tenths}`
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0s'
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

export function formatTimestamp(ms: number): string {
  const totalSeconds = Math.max(0, ms) / 1000
  return `${totalSeconds.toFixed(2)}s`
}

/** Builds the secure custom-protocol URL consumed by the main process handler. */
export function mediaUrl(absolutePath: string): string {
  return `visionframe-media://local/?p=${encodeURIComponent(absolutePath)}`
}

export function compressionRatio(rawBytes: number, mp4Bytes: number): string {
  if (!rawBytes || !mp4Bytes) return '—'
  return `${(rawBytes / mp4Bytes).toFixed(1)}×`
}

/**
 * The one-click AI critique prompt. It is deliberately self-contained so a user
 * can paste it into any coding agent that can read local files.
 */
export function buildAiCritiquePrompt(manifest: Manifest, folderPath: string): string {
  const forwardFolder = folderPath.replace(/\\/g, '/')
  const mp4 = manifest.files.mp4 ? `${forwardFolder}/${manifest.files.mp4}` : 'not included in this pack'
  const contactSheet = manifest.files.contactSheet
    ? `${forwardFolder}/${manifest.files.contactSheet}`
    : 'not available'
  const keyframes = manifest.files.keyframes.map((frame) => `${forwardFolder}/${frame}`)
  const markerLines =
    manifest.files.markers.length > 0
      ? manifest.files.markers
          .map((marker) => {
            const frames = marker.frames.map((frame) => `${forwardFolder}/${frame}`).join(', ')
            return `  ${String(marker.index).padStart(2, '0')}. ${formatTimestamp(
              marker.timestampMs
            )} — ${marker.label || 'Flagged animation moment'}\n      frames: ${frames}`
          })
          .join('\n')
      : '  None flagged in this session.'

  return `You are my senior UI animation and interaction reviewer. I recorded a live UI session with VisionFrame and need you to diagnose visual, motion, and interaction issues directly from the captured evidence.

CAPTURE PACK
Folder: ${forwardFolder}
Manifest: ${forwardFolder}/manifest.json
Session: ${manifest.sessionId}
Created: ${manifest.createdAt}
Target: ${manifest.targetUrl || 'not specified'}
Viewport: ${manifest.viewportTag || 'not specified'}
Duration: ${(manifest.durationMs / 1000).toFixed(2)}s at ${manifest.fps} fps
Preset: ${manifest.preset}

EVIDENCE, IN PRIORITY ORDER
1. Contact sheet (inspect this first for the macro flow and visual hierarchy):
   ${contactSheet}
2. Compressed MP4 (use for timing, easing, continuity, and any interaction not captured in stills):
   ${mp4}
3. Scene keyframes (${keyframes.length} frames):
${keyframes.length > 0 ? keyframes.map((frame) => `   - ${frame}`).join('\n') : '   - None'}
4. Flagged animation moments (micro-bursts around the exact presses):
${markerLines}

WHAT I NEED FROM YOU
- Inspect the contact sheet first and describe the end-to-end visual flow, hierarchy, and any layout or contrast defects.
- Zoom into each flagged marker burst frame-by-frame. Identify easing glitches, jumps, delayed states, layout shift, clipping, blur, jank, or incorrect enter/exit motion.
- Cross-reference the visual evidence against the current repository's CSS, component, and animation code. Cite the exact file and line range responsible for each issue.
- Return a prioritized fix list. For every fix give: severity (P0/P1/P2), the timestamp or frame evidence, the root cause, and the exact code edit or direction.
- Separate confirmed defects from subjective taste suggestions. Do not invent issues that are not visible in the evidence.
- Finish with a short list of what already looks strong so I know what not to change.`
}

export function buildGenericAiPrompt(mp4Path: string, folderPath: string): string {
  const video = mp4Path.replace(/\\/g, '/')
  const folder = folderPath.replace(/\\/g, '/')
  return `You are my senior UI animation and interaction reviewer. Inspect this screen recording and produce a prioritized critique.

Video: ${video}
Folder: ${folder}

Focus on visual hierarchy, layout stability, contrast, motion continuity, easing quality, and interaction feedback. Cross-reference what you see against this repository's CSS/JS animation code and cite exact file and line ranges for every proposed fix. Return P0/P1/P2 issues with timestamps, root cause, and a concrete code direction. Do not invent issues that are not visible in the recording.`
}
