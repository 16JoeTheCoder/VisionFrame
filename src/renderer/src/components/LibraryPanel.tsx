import { useEffect, useRef, useState } from 'react'
import {
  Check,
  Copy,
  Film,
  Flag,
  FolderOpen,
  Images,
  Loader2,
  Sparkles,
  X
} from 'lucide-react'
import { ClipRecord, ConversionProgress } from '../../../shared/ipc'
import {
  compressionRatio,
  formatBytes,
  formatDurationMs,
  mediaUrl,
  presetLabel
} from '../../../shared/presets'
import { ClipInspector } from './ClipInspector'

interface LibraryPanelProps {
  jobs: ConversionProgress[]
  clips: ClipRecord[]
  selectedClip: ClipRecord | null
  onSelectClip: (clipId: string) => void
  onBackToLibrary: () => void
  onCopyPrompt: (clip: ClipRecord) => Promise<void>
  onOpenFolder: (folderPath: string) => void
  onReveal: (targetPath: string) => void
  onDismissJob: (jobId: string) => void
}

const STAGE_LABELS: Record<ConversionProgress['stage'], string> = {
  queued: 'Queued',
  encoding: 'Encoding MP4',
  keyframes: 'Extracting keyframes',
  markers: 'Flagged bursts',
  'contact-sheet': 'Contact sheet',
  manifest: 'Manifest',
  finalizing: 'Finalizing',
  complete: 'Complete',
  error: 'Failed'
}

function formatCreatedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

function JobCard({ job, onDismiss }: { job: ConversionProgress; onDismiss: () => void }) {
  const failed = job.stage === 'error'
  const complete = job.stage === 'complete'
  return (
    <article
      className={`rounded-xl border p-3 ${
        failed
          ? 'border-live/30 bg-live/[0.045]'
          : 'border-accent/25 bg-gradient-to-br from-accent/[0.07] via-surface-raised/80 to-surface'
      }`}
      aria-live="polite"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <span
            className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${
              failed
                ? 'border-live/25 bg-live/10 text-red-300'
                : 'border-accent/25 bg-accent/10 text-accent-bright'
            }`}
          >
            {failed ? (
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            ) : complete ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12px] font-medium text-zinc-200">{presetLabel(job.preset)}</span>
              <span className="chip border-line bg-obsidian/60 text-[9.5px] text-zinc-500">
                {job.sessionId.slice(0, 8)}
              </span>
            </div>
            <p className="mt-1 truncate text-[10.5px] text-zinc-500">
              {job.message}
              {job.detail && !failed ? <span className="text-zinc-500"> — {job.detail}</span> : null}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className={`mono text-[11px] font-medium ${failed ? 'text-red-300' : 'text-indigo-200'}`}>
            {failed ? 'Error' : `${job.percent}%`}
          </span>
          {failed && (
            <button
              type="button"
              onClick={onDismiss}
              className="flex h-6 w-6 items-center justify-center rounded text-zinc-500 hover:bg-white/5 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70"
              aria-label="Dismiss failed conversion"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-obsidian/80" aria-hidden="true">
        <div
          className={`relative h-full rounded-full transition-[width] duration-300 ease-out ${
            failed
              ? 'bg-live'
              : complete
                ? 'bg-good'
                : 'bg-gradient-to-r from-accent-deep via-accent to-accent-bright'
          }`}
          style={{ width: `${failed ? 100 : Math.max(job.percent > 0 ? 3 : 1.5, job.percent)}%` }}
        >
          {!failed && !complete && <span className="progress-shimmer absolute inset-0 rounded-full" />}
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        <span className={`text-[9.5px] font-semibold uppercase tracking-[0.13em] ${failed ? 'text-red-300/80' : 'text-zinc-500'}`}>
          {STAGE_LABELS[job.stage]}
        </span>
        {failed && job.detail && (
          <span className="max-w-[70%] truncate text-[9.5px] text-red-300/70" title={job.detail}>
            {job.detail}
          </span>
        )}
      </div>
    </article>
  )
}

function ClipCard({
  clip,
  copied,
  onOpen,
  onCopy,
  onOpenFolder
}: {
  clip: ClipRecord
  copied: boolean
  onOpen: () => void
  onCopy: () => void
  onOpenFolder: () => void
}) {
  const thumbnail = clip.contactSheetPath ?? clip.keyframePaths[0]
  const hasCompression = clip.rawWebmBytes > 0 && clip.mp4Bytes > 0
  const flagCount = clip.markerBursts.length

  return (
    <article className="group relative overflow-hidden rounded-xl border border-line bg-surface-raised/55 transition-colors duration-150 hover:border-zinc-600 hover:bg-surface-hover/55">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Inspect ${clip.title}`}
        className="absolute inset-0 z-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-bright/70"
      />
      <div className="pointer-events-none relative z-10 flex gap-3 p-2.5">
        <div className="relative aspect-video w-[132px] shrink-0 overflow-hidden rounded-lg border border-line/70 bg-obsidian xl:w-[158px]">
          {thumbnail ? (
            <img
              src={mediaUrl(thumbnail)}
              alt=""
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
              draggable={false}
            />
          ) : (
            <div className="checker flex h-full w-full items-center justify-center bg-gradient-to-br from-surface-hover to-obsidian text-zinc-700">
              <Film className="h-6 w-6" aria-hidden="true" />
            </div>
          )}
          <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded border border-white/10 bg-black/60 px-1.5 py-1 text-[8.5px] font-semibold uppercase tracking-wide text-zinc-300 backdrop-blur-sm">
            {clip.preset === 'keyframes-only' ? (
              <Images className="h-2.5 w-2.5" aria-hidden="true" />
            ) : (
              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
            )}
            {clip.preset === 'ai-critique-pack' ? 'AI Pack' : clip.preset === 'mp4-clean' ? 'MP4' : 'Frames'}
          </span>
          <span className="mono absolute bottom-1.5 right-1.5 rounded border border-white/10 bg-black/65 px-1.5 py-0.5 text-[9px] font-medium text-zinc-200 backdrop-blur-sm">
            {formatDurationMs(clip.durationMs)}
          </span>
          {flagCount > 0 && (
            <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded border border-amber-400/25 bg-black/65 px-1.5 py-0.5 text-[9px] font-medium text-amber-200 backdrop-blur-sm">
              <Flag className="h-2.5 w-2.5" aria-hidden="true" />
              {flagCount}
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-w-0">
            <h3 className="truncate text-[12.5px] font-medium tracking-[-0.01em] text-zinc-200 group-hover:text-zinc-50">
              {clip.title}
            </h3>
            <p className="mt-0.5 truncate text-[10px] text-zinc-500">
              {formatCreatedAt(clip.createdAt)}
              {clip.viewportTag ? ` · ${clip.viewportTag}` : ''}
              {clip.fps > 0 ? ` · ${clip.fps} fps` : ''}
            </p>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {hasCompression && (
              <span className="chip border-good/25 bg-good/[0.07] px-2 py-1 text-[9.5px] text-emerald-300">
                {formatBytes(clip.rawWebmBytes)} → {formatBytes(clip.mp4Bytes)}
                <span className="mono text-emerald-200/70">{compressionRatio(clip.rawWebmBytes, clip.mp4Bytes)}</span>
              </span>
            )}
            <span className="chip border-line bg-obsidian/50 px-2 py-1 text-[9.5px] text-zinc-400">
              {clip.keyframeCount} frames
            </span>
            <span className="chip border-amber-400/15 bg-amber-400/[0.05] px-2 py-1 text-[9.5px] text-amber-300/90">
              <Flag className="h-2.5 w-2.5" aria-hidden="true" />
              {flagCount}
            </span>
          </div>

          <div className="pointer-events-auto mt-auto flex items-center justify-end gap-1.5 pt-2">
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                onOpenFolder()
              }}
              className="btn-ghost h-7 px-2 text-[10px]"
              title="Open clip folder"
            >
              <FolderOpen className="h-3 w-3" aria-hidden="true" />
              <span className="hidden xl:inline">Open Folder</span>
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                onCopy()
              }}
              className={`btn h-7 px-2.5 text-[10px] ${
                copied
                  ? 'border-good/35 bg-good/10 text-emerald-300'
                  : 'border-accent/25 bg-accent/10 text-indigo-200 hover:bg-accent/15'
              }`}
              title="Copy the AI critique prompt for this clip"
            >
              {copied ? <Check className="h-3 w-3" aria-hidden="true" /> : <Copy className="h-3 w-3" aria-hidden="true" />}
              {copied ? 'Copied!' : 'Copy AI Prompt'}
            </button>
          </div>
        </div>
      </div>
    </article>
  )
}

export function LibraryPanel({
  jobs,
  clips,
  selectedClip,
  onSelectClip,
  onBackToLibrary,
  onCopyPrompt,
  onOpenFolder,
  onReveal,
  onDismissJob
}: LibraryPanelProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const copiedTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current)
    }
  }, [])

  const handleCopy = async (clip: ClipRecord): Promise<void> => {
    try {
      await onCopyPrompt(clip)
      setCopiedId(clip.id)
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current)
      copiedTimer.current = window.setTimeout(() => setCopiedId(null), 2000)
    } catch {
      // App surfaces the error toast.
    }
  }

  const activeJobs = jobs.filter((job) => job.stage !== 'complete' && job.stage !== 'error')
  const flaggedFrames = clips.reduce((sum, clip) => sum + clip.markerBurstFrameCount, 0)

  return (
    <section className="panel flex min-h-0 min-w-0 flex-col overflow-hidden" aria-label="Clip library">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line/70 px-4">
        <div className="min-w-0">
          <p className="label">{selectedClip ? 'Review' : 'Library'}</p>
          <h2 className="truncate text-[14px] font-semibold tracking-[-0.02em] text-zinc-100">
            {selectedClip ? 'Clip inspector' : 'Clip library'}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {activeJobs.length > 0 && (
            <span className="chip border-accent/25 bg-accent/[0.08] text-indigo-200">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              {activeJobs.length} converting
            </span>
          )}
          <span className="chip border-line bg-surface-raised text-zinc-500">
            {clips.length} clip{clips.length === 1 ? '' : 's'}
          </span>
        </div>
      </header>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-3 xl:p-4">
        {activeJobs.length > 0 && (
          <section className="mb-4" aria-label="Conversion queue">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Converting now</h3>
              <span className="mono text-[10px] text-zinc-500">sequential · 1 worker</span>
            </div>
            <div className="space-y-2">
              {activeJobs.map((job) => (
                <JobCard key={job.jobId} job={job} onDismiss={() => onDismissJob(job.jobId)} />
              ))}
            </div>
          </section>
        )}

        {jobs.some((job) => job.stage === 'error') && (
          <section className="mb-4" aria-label="Conversion errors">
            <div className="space-y-2">
              {jobs
                .filter((job) => job.stage === 'error')
                .map((job) => (
                  <JobCard key={job.jobId} job={job} onDismiss={() => onDismissJob(job.jobId)} />
                ))}
            </div>
          </section>
        )}

        {selectedClip ? (
          <ClipInspector
            clip={selectedClip}
            copied={copiedId === selectedClip.id}
            onBack={onBackToLibrary}
            onCopyPrompt={handleCopy}
            onOpenFolder={onOpenFolder}
            onReveal={onReveal}
          />
        ) : clips.length > 0 ? (
          <section aria-label="Completed clips">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Completed clips</h3>
              <span className="mono text-[10px] text-zinc-500">
                {flaggedFrames > 0 ? `${flaggedFrames} flagged frames captured` : 'AI-ready evidence packs'}
              </span>
            </div>
            <div className="space-y-2">
              {clips.map((clip) => (
                <ClipCard
                  key={clip.id}
                  clip={clip}
                  copied={copiedId === clip.id}
                  onOpen={() => onSelectClip(clip.id)}
                  onCopy={() => void handleCopy(clip)}
                  onOpenFolder={() => onOpenFolder(clip.folderPath)}
                />
              ))}
            </div>
          </section>
        ) : (
          <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-dashed border-line bg-obsidian/30 px-6 py-10 text-center">
            <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-raised">
              <Sparkles className="h-6 w-6 text-accent-bright" aria-hidden="true" />
              <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-surface text-[9px] font-semibold text-zinc-500">
                1
              </span>
            </div>
            <h3 className="mt-4 text-[14px] font-semibold tracking-[-0.02em] text-zinc-200">Your first critique pack starts here</h3>
            <p className="mt-1.5 max-w-[340px] text-[11.5px] leading-5 text-zinc-500">
              Record a flow, flag animation moments as they happen, and VisionFrame will package an MP4, keyframes,
              contact sheet, and manifest for your AI reviewer.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
              <span className="chip border-line bg-surface-raised text-zinc-500">Record</span>
              <span className="text-[10px] text-zinc-700">→</span>
              <span className="chip border-amber-400/20 bg-amber-400/[0.06] text-amber-300">
                <Flag className="h-3 w-3" aria-hidden="true" />
                Flag moments
              </span>
              <span className="text-[10px] text-zinc-700">→</span>
              <span className="chip border-accent/25 bg-accent/[0.08] text-indigo-200">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                Copy AI prompt
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
