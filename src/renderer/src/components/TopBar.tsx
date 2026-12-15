import {
  Activity,
  Aperture,
  ArrowUpCircle,
  ChevronDown,
  Download,
  Folder,
  FolderOpen,
  Settings2
} from 'lucide-react'
import {
  AppSettings,
  DiagnosticsReport,
  PresetId,
  UpdateState
} from '../../../shared/ipc'
import { PRESETS } from '../../../shared/presets'

interface TopBarProps {
  settings: AppSettings
  diagnostics: DiagnosticsReport | null
  updateState: UpdateState
  busy: boolean
  onChooseOutputDir: () => void
  onOpenOutputFolder: () => void
  onSelectPreset: (preset: PresetId) => void
  onOpenDoctor: () => void
  onOpenSettings: () => void
  onUpdateAction: () => void
}

export function TopBar({
  settings,
  diagnostics,
  updateState,
  busy,
  onChooseOutputDir,
  onOpenOutputFolder,
  onSelectPreset,
  onOpenDoctor,
  onOpenSettings,
  onUpdateAction
}: TopBarProps) {
  const failures = diagnostics?.checks.filter((check) => check.status === 'fail').length ?? 0
  const warnings = diagnostics?.checks.filter((check) => check.status === 'warn').length ?? 0
  const health = !diagnostics ? 'pending' : failures > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass'
  const healthLabel = !diagnostics ? 'Checking…' : failures > 0 ? `${failures} issue${failures === 1 ? '' : 's'}` : warnings > 0 ? `${warnings} notice${warnings === 1 ? '' : 's'}` : 'System OK'
  const healthDot =
    health === 'pass'
      ? 'bg-good shadow-[0_0_8px_rgba(16,185,129,0.8)]'
      : health === 'warn'
        ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.7)]'
        : health === 'fail'
          ? 'bg-live shadow-[0_0_8px_rgba(239,68,68,0.8)]'
          : 'bg-zinc-600 animate-soft-pulse'

  const updateVisible =
    updateState.status === 'downloaded' ||
    updateState.status === 'available' ||
    updateState.status === 'downloading'
  const updateLabel =
    updateState.status === 'downloaded'
      ? 'Restart to update'
      : updateState.status === 'downloading'
        ? `Updating ${updateState.percent ?? 0}%`
        : updateState.version
          ? `v${updateState.version} available`
          : 'Update available'

  const isMac = window.visionFrame.platform === 'darwin'
  const isWindows = window.visionFrame.platform === 'win32'
  const chromePadding = isMac ? 'pl-[78px]' : isWindows ? 'pr-[150px]' : 'px-3'

  return (
    <header
      className={`app-drag relative z-30 flex h-[52px] shrink-0 items-center gap-3 border-b border-line/70 bg-obsidian/85 backdrop-blur-xl ${
        isMac || isWindows ? chromePadding : 'px-3'
      }`}
    >
      <div className="app-no-drag flex shrink-0 items-center gap-2.5">
        <div className="relative flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-400/30 bg-gradient-to-br from-accent via-indigo-600 to-indigo-800 shadow-[0_8px_24px_-10px_rgba(99,102,241,0.9)]">
          <Aperture className="h-4 w-4 text-white" strokeWidth={2.2} aria-hidden="true" />
        </div>
        <div className="flex flex-col leading-none">
          <span className="text-[13.5px] font-semibold tracking-[-0.02em] text-zinc-100">VisionFrame</span>
          <span className="mt-1 hidden text-[9px] font-semibold uppercase tracking-[0.2em] text-zinc-500 2xl:block">
            Capture Studio
          </span>
        </div>
      </div>

      <div className="h-5 w-px shrink-0 bg-line/80" aria-hidden="true" />

      <div className="app-no-drag flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onChooseOutputDir}
          className="group flex h-8 min-w-0 items-center gap-2 rounded-lg border border-line/80 bg-surface/70 px-2.5 text-left transition-colors hover:border-zinc-600 hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70 focus-visible:ring-offset-2 focus-visible:ring-offset-obsidian"
          title={`Output folder: ${settings.outputDir}\nClick to change.`}
          aria-label="Change output folder"
        >
          <Folder className="h-3.5 w-3.5 shrink-0 text-accent-bright" aria-hidden="true" />
          <span className="mono max-w-[150px] truncate text-[11.5px] text-zinc-300 2xl:max-w-[240px]">
            {settings.outputDir}
          </span>
          <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500 group-hover:text-zinc-300" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onOpenOutputFolder}
          className="icon-btn h-8 w-8"
          title="Open output folder in file manager"
          aria-label="Open output folder in file manager"
        >
          <FolderOpen className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="min-w-0 flex-1" />

      <div className="app-no-drag hidden shrink-0 items-center gap-2 lg:flex">
        <div className="seg" role="group" aria-label="Conversion preset">
          {PRESETS.map((preset) => {
            const active = settings.preset === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectPreset(preset.id)}
                disabled={busy}
                aria-pressed={active}
                title={preset.description}
                className={`seg-item px-2.5 text-[11.5px] ${active ? 'seg-item-active' : ''}`}
              >
                <span className="hidden xl:inline">{preset.label}</span>
                <span className="xl:hidden">{preset.shortLabel}</span>
              </button>
            )
          })}
        </div>
      </div>

      {updateVisible && (
        <button
          type="button"
          onClick={onUpdateAction}
          className="app-no-drag btn border border-accent/30 bg-accent/10 px-2.5 text-[11.5px] text-accent-bright hover:bg-accent/15"
          title={updateLabel}
        >
          {updateState.status === 'downloaded' ? (
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ArrowUpCircle className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span className="hidden 2xl:inline">{updateLabel}</span>
        </button>
      )}

      <div className="app-no-drag flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenDoctor}
          className="flex h-8 items-center gap-2 rounded-lg border border-line/80 bg-surface/60 px-2.5 text-[11.5px] font-medium text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70 focus-visible:ring-offset-2 focus-visible:ring-offset-obsidian"
          title={diagnostics ? `System Doctor · ${healthLabel}` : 'Running system checks'}
          aria-label={`Open System Doctor (${healthLabel})`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${healthDot}`} aria-hidden="true" />
          <Activity className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden 2xl:inline">{healthLabel}</span>
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          className="icon-btn h-8 w-8"
          title="Studio settings"
          aria-label="Open studio settings"
        >
          <Settings2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </header>
  )
}
