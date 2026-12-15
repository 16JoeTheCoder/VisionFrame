import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpCircle,
  Check,
  CircleAlert,
  CircleX,
  Download,
  FolderOpen,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Stethoscope,
  TriangleAlert,
  X
} from 'lucide-react'
import {
  AppSettings,
  DiagnosticsReport,
  DoctorCheck,
  UpdateState
} from '../../../shared/ipc'

type ModalSection = 'doctor' | 'settings'

interface DiagnosticsModalProps {
  open: boolean
  initialSection: ModalSection
  report: DiagnosticsReport | null
  settings: AppSettings
  updateState: UpdateState
  onClose: () => void
  onRefresh: () => Promise<void>
  onUpdateSettings: (patch: Partial<AppSettings>) => void
  onChooseOutputDir: () => void
  onCheckUpdates: () => Promise<void>
  onInstallUpdate: () => void
  onOpenRelease: () => void
}

function CheckIcon({ status }: { status: DoctorCheck['status'] }) {
  if (status === 'pass') return <Check className="h-3.5 w-3.5" aria-hidden="true" />
  if (status === 'warn') return <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" />
  return <CircleX className="h-3.5 w-3.5" aria-hidden="true" />
}

function checkTone(status: DoctorCheck['status']): string {
  if (status === 'pass') return 'border-good/20 bg-good/[0.05] text-emerald-300'
  if (status === 'warn') return 'border-amber-400/25 bg-amber-400/[0.05] text-amber-300'
  return 'border-live/25 bg-live/[0.05] text-red-300'
}

function Toggle({
  checked,
  onChange,
  label
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70 focus-visible:ring-offset-2 focus-visible:ring-offset-obsidian ${
        checked ? 'border-accent/40 bg-accent' : 'border-line bg-surface-hover'
      }`}
    >
      <span
        className={`h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-150 ${
          checked ? 'translate-x-[19px]' : 'translate-x-[3px]'
        }`}
        aria-hidden="true"
      />
    </button>
  )
}

function SettingCard({
  title,
  description,
  children
}: {
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-obsidian/35 px-3 py-3">
      <div className="min-w-0">
        <p className="text-[12px] font-medium text-zinc-200">{title}</p>
        <p className="mt-0.5 text-[10.5px] leading-4 text-zinc-500">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function DiagnosticsModal({
  open,
  initialSection,
  report,
  settings,
  updateState,
  onClose,
  onRefresh,
  onUpdateSettings,
  onChooseOutputDir,
  onCheckUpdates,
  onInstallUpdate,
  onOpenRelease
}: DiagnosticsModalProps) {
  const [section, setSection] = useState<ModalSection>(initialSection)
  const [refreshing, setRefreshing] = useState(false)
  const [checking, setChecking] = useState(false)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const drawerRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (open) {
      setSection(initialSection)
      window.setTimeout(() => closeButtonRef.current?.focus(), 40)
    }
  }, [open, initialSection])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose()
        return
      }
      if (event.key !== 'Tab' || !drawerRef.current) return
      const focusable = [
        ...drawerRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
        )
      ]
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const checks = report?.checks ?? []
  const failures = checks.filter((check) => check.status === 'fail').length
  const warnings = checks.filter((check) => check.status === 'warn').length
  const passes = checks.filter((check) => check.status === 'pass').length
  const overall = !report ? 'pending' : failures > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass'

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  const handleCheckUpdates = async (): Promise<void> => {
    setChecking(true)
    try {
      await onCheckUpdates()
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        aria-label="Close settings"
        onClick={onClose}
        className="absolute inset-0 h-full w-full bg-black/65 backdrop-blur-sm"
      />
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="diagnostics-title"
        className="absolute right-0 top-0 flex h-full w-full max-w-[520px] animate-fade-up flex-col border-l border-line bg-surface shadow-2xl"
      >
        <header className="flex h-[64px] shrink-0 items-center justify-between gap-3 border-b border-line/80 px-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-accent/25 bg-accent/10 text-accent-bright">
              <Settings2 className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="label">Studio control</p>
              <h2 id="diagnostics-title" className="text-[14px] font-semibold tracking-[-0.02em] text-zinc-100">
                Doctor &amp; settings
              </h2>
            </div>
          </div>
          <button ref={closeButtonRef} type="button" onClick={onClose} className="icon-btn" aria-label="Close dialog">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <div className="shrink-0 border-b border-line/80 p-3">
          <div className="seg w-full" role="tablist" aria-label="Doctor and settings sections">
            <button
              type="button"
              role="tab"
              aria-selected={section === 'doctor'}
              onClick={() => setSection('doctor')}
              className={`seg-item h-8 flex-1 ${section === 'doctor' ? 'seg-item-active' : ''}`}
            >
              <Stethoscope className="h-3.5 w-3.5" aria-hidden="true" />
              System Doctor
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'settings'}
              onClick={() => setSection('settings')}
              className={`seg-item h-8 flex-1 ${section === 'settings' ? 'seg-item-active' : ''}`}
            >
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
              Settings
            </button>
          </div>
        </div>

        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4">
          {section === 'doctor' ? (
            <div className="space-y-4">
              <div
                className={`rounded-xl border p-3.5 ${
                  overall === 'pass'
                    ? 'border-good/25 bg-good/[0.05]'
                    : overall === 'warn'
                      ? 'border-amber-400/25 bg-amber-400/[0.05]'
                      : overall === 'fail'
                        ? 'border-live/25 bg-live/[0.05]'
                        : 'border-line bg-obsidian/35'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
                      overall === 'pass'
                        ? 'border-good/25 bg-good/10 text-emerald-300'
                        : overall === 'warn'
                          ? 'border-amber-400/25 bg-amber-400/10 text-amber-300'
                          : overall === 'fail'
                            ? 'border-live/25 bg-live/10 text-red-300'
                            : 'border-line bg-surface-hover text-zinc-400'
                    }`}
                  >
                    {overall === 'pass' ? (
                      <ShieldCheck className="h-5 w-5" aria-hidden="true" />
                    ) : overall === 'warn' ? (
                      <TriangleAlert className="h-5 w-5" aria-hidden="true" />
                    ) : overall === 'fail' ? (
                      <CircleAlert className="h-5 w-5" aria-hidden="true" />
                    ) : (
                      <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-semibold text-zinc-100">
                      {overall === 'pass'
                        ? 'Ready to record'
                        : overall === 'warn'
                          ? 'Ready with notices'
                          : overall === 'fail'
                            ? 'Action required'
                            : 'Running system checks…'}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-5 text-zinc-400">
                      {report
                        ? `${passes} passed · ${warnings} warnings · ${failures} failed`
                        : 'Inspecting the media engine, capture session, and output folder.'}
                      {report ? ` · ${report.platform} ${report.arch} · ${report.sessionType}` : ''}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <span className="chip border-line bg-obsidian/50 text-zinc-500">v{report?.appVersion ?? '—'}</span>
                      <span className="chip border-line bg-obsidian/50 text-zinc-500">Electron {report?.electronVersion ?? '—'}</span>
                      <span className="chip border-line bg-obsidian/50 text-zinc-500">Node {report?.nodeVersion ?? '—'}</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Health checks</h3>
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  disabled={refreshing}
                  className="btn-ghost h-7 px-2 text-[10.5px]"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Run again
                </button>
              </div>

              <ul className="space-y-2">
                {checks.length === 0 ? (
                  <li className="rounded-xl border border-line bg-obsidian/35 px-3 py-5 text-center text-[11px] text-zinc-500">
                    Running diagnostics…
                  </li>
                ) : (
                  checks.map((check) => (
                    <li key={check.id} className="flex items-start gap-2.5 rounded-xl border border-line bg-obsidian/35 px-3 py-2.5">
                      <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${checkTone(check.status)}`}>
                        <CheckIcon status={check.status} />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[11.5px] font-medium text-zinc-200">{check.label}</p>
                        <p className="mt-0.5 break-words text-[10px] leading-4 text-zinc-500">{check.detail}</p>
                      </div>
                    </li>
                  ))
                )}
              </ul>

              <div className="rounded-xl border border-line bg-obsidian/35 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-200">
                      <ArrowUpCircle className="h-3.5 w-3.5 text-accent-bright" aria-hidden="true" />
                      Software updates
                    </p>
                    <p className="mt-1 text-[10.5px] leading-4 text-zinc-500">
                      v{report?.appVersion ?? '0.1.0'} · {updateState.mode} channel · {updateState.status}
                      {updateState.version ? ` · v${updateState.version}` : ''}
                    </p>
                  </div>
                  {updateState.status === 'downloaded' ? (
                    <button type="button" onClick={onInstallUpdate} className="btn-primary h-8 px-2.5 text-[10.5px]">
                      <Download className="h-3 w-3" aria-hidden="true" />
                      Restart
                    </button>
                  ) : updateState.status === 'available' ? (
                    <button type="button" onClick={onOpenRelease} className="btn-secondary h-8 px-2.5 text-[10.5px]">
                      Release
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleCheckUpdates()}
                      disabled={checking}
                      className="btn-secondary h-8 px-2.5 text-[10.5px]"
                    >
                      {checking ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      )}
                      Check
                    </button>
                  )}
                </div>
                {updateState.error && (
                  <p className="mt-2 break-words rounded-md border border-live/20 bg-live/[0.05] px-2 py-1.5 text-[9.5px] leading-4 text-red-300/90">
                    {updateState.error}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <section>
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Keyframe intelligence</h3>
                <p className="mt-1 text-[10.5px] leading-4 text-zinc-500">
                  Controls the evidence density of every AI Critique Pack.
                </p>
                <div className="mt-2.5 space-y-2">
                  <div className="rounded-xl border border-line bg-obsidian/35 px-3 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-[12px] font-medium text-zinc-200">Extraction mode</p>
                        <p className="mt-0.5 text-[10.5px] leading-4 text-zinc-500">Scene changes preserve visual transitions.</p>
                      </div>
                      <div className="seg" role="group" aria-label="Keyframe extraction mode">
                        {(['scene', 'fps'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            aria-pressed={settings.keyframeMode === mode}
                            onClick={() => onUpdateSettings({ keyframeMode: mode })}
                            className={`seg-item px-2 text-[10.5px] ${settings.keyframeMode === mode ? 'seg-item-active' : ''}`}
                          >
                            {mode === 'scene' ? 'Scene' : 'Fixed fps'}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className={`rounded-xl border border-line bg-obsidian/35 px-3 py-3 ${settings.keyframeMode !== 'scene' ? 'opacity-60' : ''}`}>
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="scene-sensitivity" className="text-[12px] font-medium text-zinc-200">
                        Scene sensitivity
                      </label>
                      <span className="mono text-[11px] text-accent-bright">{settings.sceneSensitivity.toFixed(2)}</span>
                    </div>
                    <input
                      id="scene-sensitivity"
                      type="range"
                      min={0.03}
                      max={0.25}
                      step={0.01}
                      value={settings.sceneSensitivity}
                      disabled={settings.keyframeMode !== 'scene'}
                      onChange={(event) => onUpdateSettings({ sceneSensitivity: Number(event.target.value) })}
                      className="mt-2.5 w-full accent-[#6366F1]"
                    />
                    <p className="mt-1 text-[10px] text-zinc-500">Lower = more sensitive. 0.08 is the studio default.</p>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className={`rounded-xl border border-line bg-obsidian/35 px-3 py-3 ${settings.keyframeMode !== 'fps' ? 'opacity-60' : ''}`}>
                      <label htmlFor="fixed-fps" className="text-[12px] font-medium text-zinc-200">
                        Fixed fps
                      </label>
                      <select
                        id="fixed-fps"
                        value={settings.fixedFps}
                        disabled={settings.keyframeMode !== 'fps'}
                        onChange={(event) => onUpdateSettings({ fixedFps: Number(event.target.value) })}
                        className="field mt-2 h-8 px-2 text-[11px]"
                      >
                        {[1, 2, 3, 4, 5, 6].map((value) => (
                          <option key={value} value={value}>
                            {value} fps
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="rounded-xl border border-line bg-obsidian/35 px-3 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="max-keyframes" className="text-[12px] font-medium text-zinc-200">
                          Frame cap
                        </label>
                        <span className="mono text-[11px] text-accent-bright">{settings.maxKeyframes}</span>
                      </div>
                      <input
                        id="max-keyframes"
                        type="range"
                        min={3}
                        max={60}
                        step={1}
                        value={settings.maxKeyframes}
                        onChange={(event) => onUpdateSettings({ maxKeyframes: Number(event.target.value) })}
                        className="mt-2.5 w-full accent-[#6366F1]"
                      />
                    </div>
                  </div>
                </div>
              </section>

              <section>
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Capture &amp; storage</h3>
                <div className="mt-2.5 space-y-2">
                  <div className="rounded-xl border border-line bg-obsidian/35 px-3 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[12px] font-medium text-zinc-200">Output folder</p>
                        <p className="mt-0.5 mono truncate text-[10px] text-zinc-500" title={settings.outputDir}>
                          {settings.outputDir}
                        </p>
                      </div>
                      <button type="button" onClick={onChooseOutputDir} className="btn-secondary h-8 shrink-0 px-2.5 text-[10.5px]">
                        <FolderOpen className="h-3 w-3" aria-hidden="true" />
                        Change
                      </button>
                    </div>
                  </div>

                  <SettingCard
                    title="Auto-delete raw WebM"
                    description="Delete the source only after every FFmpeg pass succeeds."
                  >
                    <Toggle
                      checked={settings.autoDeleteRaw}
                      onChange={(next) => onUpdateSettings({ autoDeleteRaw: next })}
                      label="Auto-delete raw WebM after conversion"
                    />
                  </SettingCard>

                  <SettingCard
                    title="Minimize on record"
                    description="Get the recorder out of the way while the session runs."
                  >
                    <Toggle
                      checked={settings.minimizeOnRecord}
                      onChange={(next) => onUpdateSettings({ minimizeOnRecord: next })}
                      label="Minimize the window when recording starts"
                    />
                  </SettingCard>
                </div>
              </section>

              <section>
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Updates</h3>
                <div className="mt-2.5 rounded-xl border border-line bg-obsidian/35 px-3 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[12px] font-medium text-zinc-200">VisionFrame v{report?.appVersion ?? '0.1.0'}</p>
                      <p className="mt-0.5 text-[10.5px] leading-4 text-zinc-500">
                        {updateState.status === 'downloaded'
                          ? `v${updateState.version} downloaded and ready to install.`
                          : updateState.status === 'available'
                            ? `v${updateState.version} is available.`
                            : 'Checks GitHub releases after launch and on demand.'}
                      </p>
                    </div>
                    {updateState.status === 'downloaded' ? (
                      <button type="button" onClick={onInstallUpdate} className="btn-primary h-8 px-2.5 text-[10.5px]">
                        <Download className="h-3 w-3" aria-hidden="true" />
                        Restart
                      </button>
                    ) : updateState.status === 'available' ? (
                      <button type="button" onClick={onOpenRelease} className="btn-secondary h-8 px-2.5 text-[10.5px]">
                        Open release
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleCheckUpdates()}
                        disabled={checking}
                        className="btn-secondary h-8 px-2.5 text-[10.5px]"
                      >
                        {checking ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        )}
                        Check for updates
                      </button>
                    )}
                  </div>
                  {updateState.error && (
                    <p className="mt-2 break-words text-[9.5px] leading-4 text-red-300/80">{updateState.error}</p>
                  )}
                </div>
              </section>
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
