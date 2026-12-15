import { useEffect, useState } from 'react'
import {
  Check,
  Copy,
  Film,
  Flag,
  FolderOpen,
  Images,
  LayoutGrid,
  Play,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import { ClipRecord } from '../../../shared/ipc'
import {
  compressionRatio,
  formatBytes,
  formatDurationMs,
  formatTimestamp,
  mediaUrl,
  presetLabel
} from '../../../shared/presets'

type InspectorTab = 'video' | 'sheet' | 'frames'

interface ClipInspectorProps {
  clip: ClipRecord
  copied: boolean
  onBack: () => void
  onCopyPrompt: (clip: ClipRecord) => Promise<void>
  onOpenFolder: (folderPath: string) => void
  onReveal: (targetPath: string) => void
}

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath
}

function formatCreatedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

export function ClipInspector({
  clip,
  copied,
  onBack,
  onCopyPrompt,
  onOpenFolder,
  onReveal
}: ClipInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('video')
  const [zoomed, setZoomed] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)

  useEffect(() => {
    setTab(clip.preset === 'keyframes-only' ? 'frames' : 'video')
    setZoomed(false)
    setLightbox(null)
  }, [clip.id, clip.preset])

  useEffect(() => {
    if (!lightbox) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setLightbox(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox])

  const tabs: Array<{ id: InspectorTab; label: string; icon: typeof Play; count?: number }> = [
    { id: 'video', label: 'Video Player', icon: Play },
    { id: 'sheet', label: 'AI Contact Sheet', icon: LayoutGrid },
    {
      id: 'frames',
      label: 'Frames & Flags',
      icon: Images,
      count: clip.keyframePaths.length + clip.markerBursts.reduce((sum, marker) => sum + marker.frames.length, 0)
    }
  ]

  const hasCompression = clip.rawWebmBytes > 0 && clip.mp4Bytes > 0

  return (
    <div className="animate-fade-up space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onBack} className="btn-ghost h-8 px-2 text-[11.5px]">
          <span aria-hidden="true">←</span>
          Back to library
        </button>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onOpenFolder(clip.folderPath)}
            className="btn-secondary h-8 px-2.5 text-[11.5px]"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            Open Folder
          </button>
          <button
            type="button"
            onClick={() => void onCopyPrompt(clip)}
            className={`btn h-8 px-2.5 text-[11.5px] ${
              copied
                ? 'border-good/40 bg-good/10 text-emerald-300'
                : 'border-accent/30 bg-accent/10 text-indigo-200 hover:bg-accent/15'
            }`}
          >
            {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
            {copied ? 'Copied!' : 'Copy AI Prompt'}
          </button>
        </div>
      </div>

      <div>
        <h2 className="text-[17px] font-semibold tracking-[-0.025em] text-zinc-50">{clip.title}</h2>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-zinc-500">
          <span>{formatCreatedAt(clip.createdAt)}</span>
          <span aria-hidden="true">·</span>
          <span className="mono">{formatDurationMs(clip.durationMs)}</span>
          {clip.viewportTag && (
            <>
              <span aria-hidden="true">·</span>
              <span>{clip.viewportTag}</span>
            </>
          )}
          {clip.fps > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="mono">{clip.fps} fps</span>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <span className="chip border-accent/25 bg-accent/[0.08] text-indigo-200">
          <Sparkles className="h-3 w-3" aria-hidden="true" />
          {presetLabel(clip.preset)}
        </span>
        {hasCompression && (
          <span className="chip border-good/25 bg-good/[0.08] text-emerald-300">
            {formatBytes(clip.rawWebmBytes)} → {formatBytes(clip.mp4Bytes)}
            <span className="mono text-emerald-200/80">{compressionRatio(clip.rawWebmBytes, clip.mp4Bytes)}</span>
          </span>
        )}
        <span className="chip border-line bg-surface-raised text-zinc-400">
          {clip.keyframeCount} keyframes
        </span>
        <span className="chip border-amber-400/20 bg-amber-400/[0.06] text-amber-300">
          <Flag className="h-3 w-3" aria-hidden="true" />
          {clip.markerBursts.length} flag{clip.markerBursts.length === 1 ? '' : 's'}
        </span>
      </div>

      <div role="tablist" aria-label="Clip inspector views" className="flex gap-1 rounded-xl border border-line bg-obsidian/60 p-1">
        {tabs.map((item) => {
          const Icon = item.icon
          const active = tab === item.id
          return (
            <button
              key={item.id}
              role="tab"
              id={`tab-${item.id}`}
              aria-selected={active}
              aria-controls={`panel-${item.id}`}
              type="button"
              onClick={() => setTab(item.id)}
              className={`seg-item h-8 flex-1 px-2 text-[11px] ${active ? 'seg-item-active' : ''}`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{item.label}</span>
              <span className="sm:hidden">{item.id === 'video' ? 'Video' : item.id === 'sheet' ? 'Sheet' : 'Frames'}</span>
              {typeof item.count === 'number' && item.count > 0 && (
                <span className="mono hidden text-[9px] text-zinc-500 lg:inline">{item.count}</span>
              )}
            </button>
          )
        })}
      </div>

      {tab === 'video' && (
        <div role="tabpanel" id="panel-video" aria-labelledby="tab-video" className="space-y-2.5">
          {clip.mp4Path ? (
            <video
              key={clip.id}
              src={mediaUrl(clip.mp4Path)}
              poster={clip.contactSheetPath ? mediaUrl(clip.contactSheetPath) : undefined}
              controls
              playsInline
              preload="metadata"
              className="aspect-video w-full rounded-xl border border-line bg-black object-contain"
            >
              Your Electron runtime cannot play this MP4.
            </video>
          ) : (
            <div className="rounded-xl border border-line bg-obsidian/50 p-5 text-center">
              <Film className="mx-auto h-7 w-7 text-zinc-700" aria-hidden="true" />
              <p className="mt-2 text-[12.5px] font-medium text-zinc-300">No MP4 in this pack</p>
              <p className="mx-auto mt-1 max-w-[340px] text-[11px] leading-5 text-zinc-500">
                Keyframes Only packs skip video encoding by design. Use the AI Contact Sheet or Frames &amp; Flags tabs to
                inspect the captured evidence.
              </p>
              <button type="button" onClick={() => setTab('frames')} className="btn-secondary mt-3 h-8 px-3 text-[11px]">
                <Images className="h-3.5 w-3.5" aria-hidden="true" />
                Inspect frames
              </button>
            </div>
          )}
          <p className="text-[10.5px] leading-4 text-zinc-500">
            Streamed through the sandboxed <span className="mono text-zinc-500">visionframe-media://</span> protocol.
            Files outside this output folder are never exposed.
          </p>
        </div>
      )}

      {tab === 'sheet' && (
        <div role="tabpanel" id="panel-sheet" aria-labelledby="tab-sheet" className="space-y-2.5">
          {clip.contactSheetPath ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10.5px] text-zinc-500">Macro flow in one image — exactly what your AI reviewer sees first.</p>
                <button
                  type="button"
                  onClick={() => setZoomed((value) => !value)}
                  className="btn-ghost h-7 px-2 text-[10.5px]"
                >
                  {zoomed ? <ZoomOut className="h-3 w-3" aria-hidden="true" /> : <ZoomIn className="h-3 w-3" aria-hidden="true" />}
                  {zoomed ? 'Fit view' : 'Zoom'}
                </button>
              </div>
              <div className="checker scroll-thin max-h-[62vh] overflow-auto rounded-xl border border-line bg-obsidian p-2">
                <img
                  src={mediaUrl(clip.contactSheetPath)}
                  alt={`Contact sheet for ${clip.title}`}
                  className={`${zoomed ? 'w-[150%] max-w-none' : 'w-full'} rounded-lg transition-[width] duration-200`}
                  draggable={false}
                />
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-line bg-obsidian/50 p-5 text-center">
              <LayoutGrid className="mx-auto h-7 w-7 text-zinc-700" aria-hidden="true" />
              <p className="mt-2 text-[12.5px] font-medium text-zinc-300">No contact sheet</p>
              <p className="mx-auto mt-1 max-w-[340px] text-[11px] leading-5 text-zinc-500">
                MP4 Clean captures only produce the video. Convert with the AI Critique Pack preset to get a stitched
                contact sheet and manifest.
              </p>
            </div>
          )}
        </div>
      )}

      {tab === 'frames' && (
        <div role="tabpanel" id="panel-frames" aria-labelledby="tab-frames" className="space-y-4">
          {clip.markerBursts.length > 0 && (
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-200">
                  <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                  Flagged micro-bursts
                </h3>
                <span className="mono text-[10px] text-zinc-500">{clip.markerBursts.length} moments</span>
              </div>
              <div className="space-y-2">
                {clip.markerBursts.map((marker) => (
                  <div key={`${marker.index}-${marker.timestampMs}`} className="rounded-lg border border-amber-400/20 bg-amber-400/[0.035] p-2.5">
                    <div className="flex items-center gap-2">
                      <span className="mono flex h-5 min-w-5 items-center justify-center rounded border border-amber-400/25 bg-amber-400/10 px-1 text-[9.5px] font-semibold text-amber-300">
                        {String(marker.index).padStart(2, '0')}
                      </span>
                      <span className="mono text-[10.5px] text-amber-300/90">{formatTimestamp(marker.timestampMs)}</span>
                      <span className="truncate text-[11px] text-amber-100/80">{marker.label}</span>
                    </div>
                    {marker.frames.length > 0 ? (
                      <div className="scroll-thin mt-2 flex gap-1.5 overflow-x-auto pb-1">
                        {marker.frames.map((frame, frameIndex) => (
                          <button
                            key={frame}
                            type="button"
                            onClick={() => setLightbox(frame)}
                            className="group relative aspect-video w-24 shrink-0 overflow-hidden rounded-md border border-amber-400/15 bg-obsidian focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/70"
                            title={`${basename(frame)} — click to enlarge`}
                          >
                            <img
                              src={mediaUrl(frame)}
                              alt={`Marker ${marker.index} frame ${frameIndex + 1}`}
                              className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                              draggable={false}
                            />
                            <span className="mono absolute bottom-1 left-1 rounded bg-black/70 px-1 py-0.5 text-[8.5px] text-amber-200">
                              +{(frameIndex / 6).toFixed(2)}s
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-[10.5px] text-zinc-500">No burst frames were extracted for this flag.</p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-300">
                <Images className="h-3.5 w-3.5" aria-hidden="true" />
                Scene keyframes
              </h3>
              <span className="mono text-[10px] text-zinc-500">{clip.keyframePaths.length} frames</span>
            </div>
            {clip.keyframePaths.length > 0 ? (
              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                {clip.keyframePaths.map((frame, index) => (
                  <button
                    key={frame}
                    type="button"
                    onClick={() => setLightbox(frame)}
                    className="group relative aspect-video overflow-hidden rounded-md border border-line bg-obsidian focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70"
                    title={`${basename(frame)} — click to enlarge`}
                  >
                    <img
                      src={mediaUrl(frame)}
                      alt={`Keyframe ${index + 1}`}
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                      draggable={false}
                    />
                    <span className="mono absolute bottom-1 left-1 rounded bg-black/65 px-1 py-0.5 text-[8.5px] text-zinc-300">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-line bg-obsidian/50 px-3 py-4 text-center text-[11px] text-zinc-500">
                No keyframes in this clip.
              </p>
            )}
          </section>

          {clip.manifest ? (
            <details className="group rounded-lg border border-line bg-obsidian/50">
              <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70">
                <span className="mono">manifest.json</span>
                <span className="text-[10px] text-zinc-500 group-open:hidden">Show schema</span>
                <span className="hidden text-[10px] text-zinc-500 group-open:inline">Hide</span>
              </summary>
              <pre className="scroll-thin max-h-64 overflow-auto border-t border-line/70 p-3 text-[10px] leading-5 text-zinc-500">
                {JSON.stringify(clip.manifest, null, 2)}
              </pre>
            </details>
          ) : (
            <p className="rounded-lg border border-line bg-obsidian/50 px-3 py-2.5 text-[10.5px] text-zinc-500">
              MP4 Clean clips do not include a manifest. Use an AI Critique Pack for machine-readable evidence.
            </p>
          )}
        </div>
      )}

      {clip.rawWebmPath && (
        <button
          type="button"
          onClick={() => onReveal(clip.rawWebmPath as string)}
          className="text-[10.5px] text-zinc-500 underline-offset-4 hover:text-accent-bright hover:underline"
        >
          Reveal raw WebM backup
        </button>
      )}

      {lightbox && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-8 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-label="Frame preview"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setLightbox(null)
          }}
        >
          <button
            type="button"
            onClick={() => setLightbox(null)}
            autoFocus
            className="absolute right-5 top-5 flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70"
            aria-label="Close frame preview"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
          <figure className="flex max-h-full flex-col items-center gap-3">
            <img
              src={mediaUrl(lightbox)}
              alt="Enlarged capture frame"
              className="max-h-[calc(100vh-9rem)] max-w-full rounded-xl border border-white/10 object-contain shadow-2xl"
              draggable={false}
            />
            <figcaption className="mono text-[11px] text-zinc-500">{basename(lightbox)}</figcaption>
          </figure>
        </div>
      )}
    </div>
  )
}
