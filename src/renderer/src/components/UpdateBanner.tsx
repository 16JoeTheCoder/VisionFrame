import { useEffect, useState } from 'react'
import { ArrowUpCircle, Download, Sparkles, X } from 'lucide-react'
import { UpdateState } from '../../../shared/ipc'

interface UpdateBannerProps {
  state: UpdateState
  hidden: boolean
  onInstall: () => void
  onOpenRelease: (url: string) => void
}

export function UpdateBanner({ state, hidden, onInstall, onOpenRelease }: UpdateBannerProps) {
  const key = `${state.status}:${state.version ?? ''}`
  const [dismissed, setDismissed] = useState<string | null>(null)

  useEffect(() => {
    setDismissed(null)
  }, [key])

  const visible =
    state.status === 'downloading' ||
    state.status === 'downloaded' ||
    state.status === 'available'

  if (hidden || !visible || dismissed === key) return null

  const isManual = state.mode === 'manual'
  const versionLabel = state.version ? `v${state.version}` : 'a new version'
  const percent = Math.min(100, Math.max(0, state.percent ?? 0))

  return (
    <div
      className="fixed bottom-4 left-1/2 z-40 w-[min(620px,calc(100vw-2rem))] -translate-x-1/2 animate-fade-up"
      role="status"
      aria-live="polite"
    >
      <div className="relative overflow-hidden rounded-2xl border border-accent/30 bg-[#111116]/95 p-3 shadow-glow backdrop-blur-xl">
        <span
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-accent-bright/70 to-transparent"
          aria-hidden="true"
        />
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-accent/10 text-accent-bright">
            {state.status === 'downloaded' ? (
              <Sparkles className="h-4 w-4" aria-hidden="true" />
            ) : state.status === 'available' ? (
              <ArrowUpCircle className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Download className="h-4 w-4" aria-hidden="true" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="text-[12.5px] font-semibold text-zinc-100">
                {state.status === 'downloading'
                  ? `Downloading VisionFrame ${versionLabel}`
                  : state.status === 'downloaded'
                    ? `VisionFrame ${versionLabel} is ready`
                    : `Update ${versionLabel} available`}
              </p>
              {state.status === 'downloading' && (
                <span className="mono chip border-accent/25 bg-accent/[0.08] text-[9.5px] text-indigo-200">{percent}%</span>
              )}
            </div>
            <p className="mt-0.5 text-[10.5px] leading-4 text-zinc-500">
              {state.status === 'downloading'
                ? 'Downloading in the background. Recording and conversions are never interrupted.'
                : state.status === 'downloaded'
                  ? 'Restart when your current capture work is safe. The installer opens automatically.'
                  : isManual
                    ? 'This build updates through the GitHub release page. Open it to download the portable or .deb package.'
                    : 'Preparing the update download. VisionFrame will let you know when it is ready.'}
            </p>

            {state.status === 'downloading' && (
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-obsidian/80" aria-hidden="true">
                <div
                  className="relative h-full rounded-full bg-gradient-to-r from-accent-deep via-accent to-accent-bright transition-[width] duration-300"
                  style={{ width: `${Math.max(2, percent)}%` }}
                >
                  <span className="progress-shimmer absolute inset-0 rounded-full" />
                </div>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {state.status === 'downloaded' && (
              <button type="button" onClick={onInstall} className="btn-primary h-8 px-3 text-[11px]">
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Restart &amp; Install
              </button>
            )}
            {state.status === 'available' && isManual && state.releaseUrl && (
              <button
                type="button"
                onClick={() => onOpenRelease(state.releaseUrl as string)}
                className="btn-primary h-8 px-3 text-[11px]"
              >
                <ArrowUpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                Open GitHub Release
              </button>
            )}
            {state.status !== 'downloaded' && (
              <button
                type="button"
                onClick={() => setDismissed(key)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/5 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70"
                aria-label="Dismiss update banner"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
