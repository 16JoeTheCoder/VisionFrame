import { useState, type ReactNode } from 'react'
import {
  AppWindow,
  Check,
  Flag,
  Globe,
  Loader2,
  Mic,
  Monitor,
  MonitorUp,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  TriangleAlert,
  Volume2,
  X
} from 'lucide-react'
import {
  AppSettings,
  CaptureEnvironment,
  CaptureSource
} from '../../../shared/ipc'
import { PRESETS, VIEWPORT_TAGS, formatClock, formatTimestamp } from '../../../shared/presets'
import { RecorderController } from '../hooks/useRecorder'

interface CaptureStageProps {
  settings: AppSettings
  environment: CaptureEnvironment | null
  sources: CaptureSource[]
  sourcesLoading: boolean
  sourceHint?: string
  selectedSourceId?: string
  onSelectSource: (sourceId: string) => void
  onRefreshSources: () => void
  targetUrl: string
  onTargetUrlChange: (value: string) => void
  viewportTag: string
  onViewportTagChange: (value: string) => void
  recorder: RecorderController
  onUpdateSettings: (patch: Partial<AppSettings>) => void
}

function SectionHeading({
  step,
  title,
  aside
}: {
  step: string
  title: string
  aside?: ReactNode
}) {
  return (
    <div className="mb-2.5 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-md border border-line bg-surface-raised font-mono text-[10px] font-semibold text-zinc-500">
          {step}
        </span>
        <h3 className="text-[12px] font-semibold tracking-[-0.01em] text-zinc-200">{title}</h3>
      </div>
      {aside}
    </div>
  )
}

function SettingRow({
  title,
  hint,
  children
}: {
  title: string
  hint: string
  children: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-[12px] font-medium text-zinc-200">{title}</p>
        <p className="mt-0.5 text-[10.5px] leading-4 text-zinc-500">{hint}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function CaptureStage({
  settings,
  environment,
  sources,
  sourcesLoading,
  sourceHint,
  selectedSourceId,
  onSelectSource,
  onRefreshSources,
  targetUrl,
  onTargetUrlChange,
  viewportTag,
  onViewportTagChange,
  recorder,
  onUpdateSettings
}: CaptureStageProps) {
  const [quickLabel, setQuickLabel] = useState('')
  const [urlFocused, setUrlFocused] = useState(false)

  const isWayland = environment?.isWayland ?? false
  const controlsLocked = recorder.isActive
  const isRecording = recorder.phase === 'recording' || recorder.phase === 'paused' || recorder.phase === 'stopping'
  const isStarting = recorder.phase === 'starting'
  const isStopping = recorder.phase === 'stopping'
  const isPaused = recorder.phase === 'paused'
  const canFlag = recorder.phase === 'recording' || recorder.phase === 'paused'

  const preset = PRESETS.find((item) => item.id === settings.preset)
  const systemAudioSupported = environment?.platform === 'win32'
  const hotkey = window.visionFrame.platform === 'darwin' ? '⌘⇧R' : 'Ctrl+Shift+R'
  const flagHotkey = window.visionFrame.platform === 'darwin' ? '⌘⇧M' : 'Ctrl+Shift+M'

  const commitFlag = (): void => {
    recorder.flagMoment(quickLabel)
    setQuickLabel('')
  }

  const statusLabel = isStopping
    ? 'Finalizing'
    : isPaused
      ? 'Paused'
      : isRecording
        ? 'Recording'
        : recorder.phase === 'starting'
          ? 'Starting'
          : 'Idle'

  return (
    <section className="panel flex min-h-0 min-w-0 flex-col overflow-hidden" aria-label="Capture stage">
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4 xl:p-5">
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <p className="label">Live capture</p>
            <h2 className="mt-1 text-[19px] font-semibold tracking-[-0.03em] text-zinc-50">Capture stage</h2>
            <p className="mt-1 max-w-[380px] text-[12px] leading-5 text-zinc-500">
              Pick a source, flag the exact frames that matter, and let VisionFrame build an AI-ready critique pack.
            </p>
          </div>
          <span
            className={`chip border ${
              isRecording && !isPaused
                ? 'border-live/30 bg-live/10 text-red-300'
                : isPaused
                  ? 'border-amber-400/30 bg-amber-400/10 text-amber-300'
                  : 'border-line bg-surface-raised text-zinc-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isRecording && !isPaused ? 'bg-live animate-soft-pulse' : isPaused ? 'bg-amber-400' : 'bg-zinc-600'
              }`}
              aria-hidden="true"
            />
            {statusLabel}
          </span>
        </div>

        <section aria-label="Capture source">
          <SectionHeading
            step="1"
            title={isWayland ? 'System portal source' : 'Choose a source'}
            aside={
              !isWayland ? (
                <button
                  type="button"
                  onClick={onRefreshSources}
                  disabled={sourcesLoading || controlsLocked}
                  className="btn-ghost h-7 px-2 text-[11px]"
                  title="Refresh window and screen list"
                >
                  <RefreshCw className={`h-3 w-3 ${sourcesLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Refresh
                </button>
              ) : (
                <span className="chip border-indigo-400/20 bg-indigo-400/[0.06] text-indigo-300">
                  <MonitorUp className="h-3 w-3" aria-hidden="true" />
                  PipeWire
                </span>
              )
            }
          />

          {isWayland ? (
            <div className="relative overflow-hidden rounded-xl border border-dashed border-accent/30 bg-gradient-to-br from-accent/[0.09] via-surface-raised to-obsidian p-4">
              <div
                className="pointer-events-none absolute -right-10 -top-12 h-32 w-32 rounded-full bg-accent/15 blur-2xl"
                aria-hidden="true"
              />
              <div className="relative flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent/25 bg-accent/10 text-accent-bright">
                  <MonitorUp className="h-5 w-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-zinc-100">Select Screen / Window via System Portal</p>
                  <p className="mt-1 text-[11.5px] leading-5 text-zinc-400">
                    Recording opens your desktop portal once. VisionFrame deliberately does not request a preview grid on
                    Wayland, so you never get two competing picker dialogs.
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    <span className="chip border-line bg-obsidian/60 text-zinc-500">xdg-desktop-portal</span>
                    <span className="chip border-line bg-obsidian/60 text-zinc-500">single dialog</span>
                    <span className="chip border-line bg-obsidian/60 text-zinc-500">PipeWire stream</span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              {sourcesLoading && sources.length === 0 ? (
                <div className="grid grid-cols-2 gap-2" aria-hidden="true">
                  {[0, 1].map((item) => (
                    <div key={item} className="overflow-hidden rounded-lg border border-line bg-surface-raised">
                      <div className="aspect-video animate-pulse bg-white/[0.04]" />
                      <div className="h-7 animate-pulse bg-white/[0.02]" />
                    </div>
                  ))}
                </div>
              ) : sources.length > 0 ? (
                <div className="scroll-thin grid max-h-[226px] grid-cols-2 gap-2 overflow-y-auto pr-1" role="listbox" aria-label="Capture sources">
                  {sources.map((source) => {
                    const selected = selectedSourceId === source.id
                    return (
                      <button
                        key={source.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => onSelectSource(source.id)}
                        disabled={controlsLocked}
                        className={`group relative overflow-hidden rounded-lg border text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70 disabled:cursor-default ${
                          selected
                            ? 'border-accent/60 bg-accent/[0.06] shadow-[0_0_0_1px_rgba(99,102,241,0.24)]'
                            : 'border-line bg-surface-raised hover:border-zinc-600 hover:bg-surface-hover'
                        }`}
                      >
                        <div className="relative aspect-video w-full overflow-hidden bg-obsidian">
                          {source.thumbnailDataUrl ? (
                            <img
                              src={source.thumbnailDataUrl}
                              alt=""
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.035]"
                              draggable={false}
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-surface-hover to-obsidian text-zinc-700">
                              {source.kind === 'screen' ? (
                                <Monitor className="h-6 w-6" aria-hidden="true" />
                              ) : (
                                <AppWindow className="h-6 w-6" aria-hidden="true" />
                              )}
                            </div>
                          )}
                          <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-md border border-white/10 bg-black/55 px-1.5 py-1 text-[9px] font-semibold uppercase tracking-wide text-zinc-300 backdrop-blur-sm">
                            {source.kind === 'screen' ? (
                              <Monitor className="h-2.5 w-2.5" aria-hidden="true" />
                            ) : (
                              <AppWindow className="h-2.5 w-2.5" aria-hidden="true" />
                            )}
                            {source.kind}
                          </span>
                          {selected && (
                            <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-indigo-300/40 bg-accent text-white shadow">
                              <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 px-2 py-1.5">
                          <p className="truncate text-[11.5px] font-medium text-zinc-300 group-hover:text-zinc-100">
                            {source.name || (source.kind === 'screen' ? 'Display' : 'Window')}
                          </p>
                        </div>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-line bg-surface-raised/60 p-3.5">
                  <div className="flex items-start gap-2.5">
                    <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                    <div>
                      <p className="text-[12px] font-medium text-zinc-200">
                        {isWayland ? 'Portal unavailable' : 'No capture sources found'}
                      </p>
                      <p className="mt-1 text-[11px] leading-5 text-zinc-500">
                        {sourceHint ?? 'Check screen-recording permissions, then refresh the source list.'}
                      </p>
                      <button type="button" onClick={onRefreshSources} className="btn-secondary mt-2.5 h-8 px-2.5 text-[11px]">
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        Try again
                      </button>
                    </div>
                  </div>
                </div>
              )}
              {sourceHint && sources.length > 0 && (
                <p className="mt-2 text-[10.5px] leading-4 text-zinc-500">{sourceHint}</p>
              )}
            </>
          )}
        </section>

        <div className="my-4 h-px bg-line/60" aria-hidden="true" />

        <section aria-label="Session context">
          <SectionHeading
            step="2"
            title="Session context"
            aside={<span className="chip border-line bg-surface-raised text-zinc-500">Optional</span>}
          />
          <div className="space-y-2.5">
            <div className="relative">
              <Globe
                className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 transition-colors ${
                  urlFocused ? 'text-accent-bright' : 'text-zinc-500'
                }`}
                aria-hidden="true"
              />
              <input
                type="text"
                value={targetUrl}
                onChange={(event) => onTargetUrlChange(event.target.value)}
                onFocus={() => setUrlFocused(true)}
                onBlur={() => setUrlFocused(false)}
                disabled={controlsLocked}
                placeholder="localhost:3000/pricing"
                className="field pl-9 pr-8"
                aria-label="Target URL for this capture"
              />
              {targetUrl && (
                <button
                  type="button"
                  onClick={() => onTargetUrlChange('')}
                  disabled={controlsLocked}
                  className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/5 hover:text-zinc-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70"
                  aria-label="Clear target URL"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Viewport tag">
              {VIEWPORT_TAGS.map((tag) => {
                const active = viewportTag === tag
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => onViewportTagChange(tag)}
                    disabled={controlsLocked}
                    aria-pressed={active}
                    className={`chip border transition-colors ${
                      active
                        ? 'border-accent/40 bg-accent/10 text-indigo-200'
                        : 'border-line bg-surface-raised text-zinc-500 hover:border-zinc-600 hover:text-zinc-300'
                    }`}
                  >
                    {tag}
                  </button>
                )
              })}
            </div>
          </div>
        </section>

        <div className="my-4 h-px bg-line/60" aria-hidden="true" />

        <section aria-label="Capture setup">
          <SectionHeading
            step="3"
            title="Capture setup"
            aside={
              <span className="chip border-line bg-surface-raised text-zinc-500">
                {settings.captureResolution === 'native' ? 'Native' : settings.captureResolution} · {settings.captureFps} fps
              </span>
            }
          />
          <div className="divide-y divide-line/60 rounded-xl border border-line bg-obsidian/30 px-3">
            <SettingRow title="Frame rate" hint="Higher fidelity for easing and motion review">
              <div className="seg" role="group" aria-label="Frame rate">
                {([30, 60] as const).map((fps) => (
                  <button
                    key={fps}
                    type="button"
                    disabled={controlsLocked}
                    aria-pressed={settings.captureFps === fps}
                    onClick={() => onUpdateSettings({ captureFps: fps })}
                    className={`seg-item px-2 text-[11px] ${settings.captureFps === fps ? 'seg-item-active' : ''}`}
                  >
                    {fps} FPS
                  </button>
                ))}
              </div>
            </SettingRow>
            <SettingRow title="Resolution" hint="Native keeps the source panel's exact pixel grid">
              <div className="seg" role="group" aria-label="Capture resolution">
                {(['720p', '1080p', 'native'] as const).map((resolution) => (
                  <button
                    key={resolution}
                    type="button"
                    disabled={controlsLocked}
                    aria-pressed={settings.captureResolution === resolution}
                    onClick={() => onUpdateSettings({ captureResolution: resolution })}
                    className={`seg-item px-2 text-[11px] ${
                      settings.captureResolution === resolution ? 'seg-item-active' : ''
                    }`}
                  >
                    {resolution === 'native' ? 'Native' : resolution}
                  </button>
                ))}
              </div>
            </SettingRow>
            <SettingRow title="Audio" hint="Mic is mixed into the capture; system audio is Windows-only">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={controlsLocked}
                  aria-pressed={settings.micEnabled}
                  onClick={() => onUpdateSettings({ micEnabled: !settings.micEnabled })}
                  className={`chip border transition-colors ${
                    settings.micEnabled
                      ? 'border-good/30 bg-good/10 text-emerald-300'
                      : 'border-line bg-surface-raised text-zinc-500 hover:border-zinc-600 hover:text-zinc-300'
                  }`}
                >
                  <Mic className="h-3 w-3" aria-hidden="true" />
                  Mic
                </button>
                <button
                  type="button"
                  disabled={controlsLocked || !systemAudioSupported}
                  aria-pressed={settings.systemAudio}
                  onClick={() => onUpdateSettings({ systemAudio: !settings.systemAudio })}
                  title={systemAudioSupported ? 'Capture Windows system audio' : 'System audio loopback is only available on Windows'}
                  className={`chip border transition-colors ${
                    settings.systemAudio
                      ? 'border-good/30 bg-good/10 text-emerald-300'
                      : 'border-line bg-surface-raised text-zinc-500 hover:border-zinc-600 hover:text-zinc-300'
                  }`}
                >
                  <Volume2 className="h-3 w-3" aria-hidden="true" />
                  System
                </button>
              </div>
            </SettingRow>
          </div>
          <p className="mt-2 flex items-center gap-1.5 text-[10.5px] text-zinc-500">
            <Sparkles className="h-3 w-3 text-zinc-700" aria-hidden="true" />
            Chunks stream to disk every second. Paused time is excluded from the manifest.
          </p>
        </section>
      </div>

      <div className="shrink-0 border-t border-line/80 bg-gradient-to-b from-surface-raised/80 to-obsidian/40 p-4">
        {recorder.error && (
          <div role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-live/30 bg-live/[0.07] px-3 py-2.5">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
            <p className="flex-1 text-[11.5px] leading-5 text-red-200">{recorder.error}</p>
            <button
              type="button"
              onClick={recorder.clearError}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-red-300/70 hover:bg-white/5 hover:text-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300/70"
              aria-label="Dismiss error"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {!isRecording ? (
          <div>
            <button
              type="button"
              onClick={() => void recorder.start()}
              disabled={recorder.phase !== 'idle'}
              className="btn-primary h-12 w-full rounded-xl text-[14px] font-semibold"
            >
              {isStarting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {isWayland ? 'Waiting for system portal…' : 'Starting capture…'}
                </>
              ) : (
                <>
                  <span className="relative flex h-5 w-5 items-center justify-center rounded-full border border-white/25">
                    <span className="h-2 w-2 rounded-full bg-white" aria-hidden="true" />
                  </span>
                  Start Recording
                </>
              )}
            </button>
            <div className="mt-2 flex items-center justify-between gap-3 text-[10.5px] text-zinc-500">
              <span className="truncate">Output · {preset?.label ?? 'AI Critique Pack'}</span>
              <span className="flex shrink-0 items-center gap-1.5">
                <span className="kbd">{hotkey}</span>
                global shortcut
              </span>
            </div>
          </div>
        ) : (
          <div>
            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`flex h-4 w-4 items-center justify-center rounded-full ${
                      isPaused ? 'bg-amber-400/15' : 'bg-live/15 animate-live-ring'
                    }`}
                    aria-hidden="true"
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${isPaused ? 'bg-amber-400' : 'bg-live'}`} />
                  </span>
                  <span
                    className={`text-[10px] font-semibold uppercase tracking-[0.18em] ${
                      isPaused ? 'text-amber-300' : 'text-red-300'
                    }`}
                  >
                    {isStopping ? 'Finishing capture' : isPaused ? 'Paused · timer held' : 'Recording live'}
                  </span>
                </div>
                <div
                  className="mono mt-1 text-[30px] font-semibold leading-none tracking-[-0.04em] text-white"
                  aria-label={`Elapsed recording time ${formatClock(recorder.elapsedMs)}`}
                >
                  {formatClock(recorder.elapsedMs)}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <span className="chip border-line bg-obsidian/60 text-zinc-500">
                  {settings.captureFps} fps · {settings.captureResolution === 'native' ? 'Native' : settings.captureResolution}
                </span>
                <span className="chip border-amber-400/20 bg-amber-400/[0.07] text-amber-300">
                  <Flag className="h-3 w-3" aria-hidden="true" />
                  {recorder.markers.length} flag{recorder.markers.length === 1 ? '' : 's'}
                </span>
              </div>
            </div>

            <div className="mt-3 flex gap-2">
              <input
                type="text"
                value={quickLabel}
                onChange={(event) => setQuickLabel(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && canFlag) {
                    event.preventDefault()
                    commitFlag()
                  }
                }}
                maxLength={64}
                disabled={!canFlag}
                placeholder="Quick label — hover card jitter…"
                aria-label="Optional label for the next flagged moment"
                className="field h-10 min-w-0 flex-1 text-[12px]"
              />
              <button
                type="button"
                onClick={commitFlag}
                disabled={!canFlag}
                className="btn-amber h-10 shrink-0 px-3.5 text-[12.5px] font-semibold"
                title={`Flag this moment (${flagHotkey})`}
              >
                <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                Flag Moment
              </button>
            </div>

            {recorder.markers.length > 0 && (
              <div className="mt-2.5" aria-live="polite">
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-[9.5px] font-semibold uppercase tracking-[0.15em] text-zinc-500">
                    Flagged moments
                  </span>
                  <span className="mono text-[9.5px] text-zinc-500">{recorder.markers.length} total</span>
                </div>
                <div className="scroll-thin flex max-h-[76px] flex-wrap gap-1.5 overflow-y-auto pr-1">
                  {recorder.markers.map((marker, index) => (
                    <span
                      key={`${marker.timestampMs}-${index}`}
                      className="chip max-w-full border-amber-400/20 bg-amber-400/[0.07] text-amber-200"
                      title={`${formatTimestamp(marker.timestampMs)} — ${marker.label}`}
                    >
                      <Flag className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                      <span className="mono text-[10px] text-amber-300/90">{formatTimestamp(marker.timestampMs)}</span>
                      <span className="max-w-[150px] truncate text-[10.5px] text-amber-100/80">{marker.label}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => void recorder.togglePause()}
                disabled={isStopping}
                className="btn-secondary h-10 flex-1 text-[12px]"
              >
                {isPaused ? (
                  <>
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    Resume
                  </>
                ) : (
                  <>
                    <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                    Pause
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void recorder.stop()}
                disabled={isStopping}
                className="btn-danger h-10 flex-1 text-[12px] font-semibold"
              >
                {isStopping ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Converting…
                  </>
                ) : (
                  <>
                    <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                    Stop &amp; Convert
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
