import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  X
} from 'lucide-react'
import type {
  AppSettings,
  CaptureEnvironment,
  CaptureSource,
  ClipRecord,
  ConversionProgress,
  DiagnosticsReport,
  PresetId,
  UpdateState
} from '../../shared/ipc'
import { CaptureStage } from './components/CaptureStage'
import { DiagnosticsModal } from './components/DiagnosticsModal'
import { LibraryPanel } from './components/LibraryPanel'
import { TopBar } from './components/TopBar'
import { UpdateBanner } from './components/UpdateBanner'
import { useRecorder, type ToastTone } from './hooks/useRecorder'

interface ToastState {
  id: number
  message: string
  tone: ToastTone
}

const INITIAL_UPDATE_STATE: UpdateState = { status: 'idle', mode: 'auto' }

export default function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [environment, setEnvironment] = useState<CaptureEnvironment | null>(null)
  const [sources, setSources] = useState<CaptureSource[]>([])
  const [sourcesLoading, setSourcesLoading] = useState(true)
  const [sourceHint, setSourceHint] = useState<string | undefined>(undefined)
  const [selectedSourceId, setSelectedSourceId] = useState<string | undefined>(undefined)
  const [targetUrl, setTargetUrl] = useState('')
  const [viewportTag, setViewportTag] = useState<string>('Desktop 1440p')
  const [clips, setClips] = useState<ClipRecord[]>([])
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)
  const [jobs, setJobs] = useState<Record<string, ConversionProgress>>({})
  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport | null>(null)
  const [updateState, setUpdateState] = useState<UpdateState>(INITIAL_UPDATE_STATE)
  const [doctorOpen, setDoctorOpen] = useState(false)
  const [doctorSection, setDoctorSection] = useState<'doctor' | 'settings'>('doctor')
  const [toast, setToast] = useState<ToastState | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)

  const toastTimer = useRef<number | undefined>(undefined)
  const selectedSourceRef = useRef<CaptureSource | undefined>(undefined)
  const contextRef = useRef({ targetUrl: '', viewportTag: 'Desktop 1440p' })

  selectedSourceRef.current = sources.find((source) => source.id === selectedSourceId)
  contextRef.current = { targetUrl, viewportTag }

  useEffect(() => {
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
    }
  }, [])

  const showToast = useCallback((message: string, tone: ToastTone = 'info') => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    setToast({ id: Date.now(), message, tone })
    toastTimer.current = window.setTimeout(() => setToast(null), 3800)
  }, [])

  const loadSources = useCallback(async () => {
    setSourcesLoading(true)
    try {
      const result = await window.visionFrame.capture.listSources()
      setEnvironment({
        platform: result.platform,
        isWayland: result.isWayland,
        sessionType: result.sessionType
      })
      setSources(result.sources)
      setSourceHint(result.hint)
      setSelectedSourceId((previous) => {
        if (previous && result.sources.some((source) => source.id === previous)) return previous
        return (
          result.sources.find((source) => source.kind === 'screen')?.id ??
          result.sources[0]?.id
        )
      })
    } catch (error) {
      setSources([])
      setSourceHint(error instanceof Error ? error.message : String(error))
    } finally {
      setSourcesLoading(false)
    }
  }, [])

  const loadClips = useCallback(async () => {
    try {
      const list = await window.visionFrame.clips.list()
      setClips(list)
      setSelectedClipId((previous) =>
        previous && list.some((clip) => clip.id === previous) ? previous : null
      )
    } catch (error) {
      showToast(
        `Could not read the clip library: ${error instanceof Error ? error.message : String(error)}`,
        'error'
      )
    }
  }, [showToast])

  const refreshDiagnostics = useCallback(async () => {
    try {
      setDiagnostics(await window.visionFrame.diagnostics.run())
    } catch (error) {
      showToast(
        `System Doctor could not run: ${error instanceof Error ? error.message : String(error)}`,
        'error'
      )
    }
  }, [showToast])

  const recorder = useRecorder({
    settings,
    getSource: () => selectedSourceRef.current,
    getContext: () => contextRef.current,
    onToast: showToast
  })

  useEffect(() => {
    let disposed = false
    const boot = async (): Promise<void> => {
      try {
        const [loadedSettings, loadedUpdateState] = await Promise.all([
          window.visionFrame.settings.get(),
          window.visionFrame.updater.getState()
        ])
        if (disposed) return
        setSettings(loadedSettings)
        setUpdateState(loadedUpdateState)
        try {
          const loadedEnvironment = await window.visionFrame.capture.environment()
          if (!disposed) setEnvironment(loadedEnvironment)
        } catch {
          // listSources will retry environment discovery below.
        }
        void loadSources()
        void loadClips()
        void refreshDiagnostics()
      } catch (error) {
        if (!disposed) {
          setBootError(error instanceof Error ? error.message : String(error))
        }
      }
    }
    void boot()

    const unsubscribeProgress = window.visionFrame.events.onConversionProgress((progress) => {
      setJobs((previous) => {
        if (progress.stage === 'complete') {
          const next = { ...previous }
          delete next[progress.jobId]
          return next
        }
        return { ...previous, [progress.jobId]: progress }
      })
      if (progress.stage === 'error') {
        showToast(progress.detail ?? progress.message, 'error')
      }
    })

    const unsubscribeCompleted = window.visionFrame.events.onConversionCompleted(({ clip }) => {
      setJobs((previous) => {
        const next = { ...previous }
        for (const [jobId, job] of Object.entries(next)) {
          if (job.sessionId === clip.sessionId) delete next[jobId]
        }
        return next
      })
      setClips((previous) => [clip, ...previous.filter((candidate) => candidate.id !== clip.id)])
      showToast(`Critique pack ready — ${clip.title}`, 'success')
    })

    const unsubscribeUpdater = window.visionFrame.updater.onState((state) => {
      setUpdateState(state)
    })

    return () => {
      disposed = true
      unsubscribeProgress()
      unsubscribeCompleted()
      unsubscribeUpdater()
    }
  }, [loadClips, loadSources, refreshDiagnostics, showToast])

  // Refresh the source grid after a recording ends.
  const previousPhaseRef = useRef(recorder.phase)
  useEffect(() => {
    const previous = previousPhaseRef.current
    previousPhaseRef.current = recorder.phase
    if (
      previous !== 'idle' &&
      recorder.phase === 'idle' &&
      (previous === 'recording' || previous === 'paused' || previous === 'stopping')
    ) {
      void loadSources()
    }
  }, [recorder.phase, loadSources])

  const handleUpdateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      setSettings((previous) => (previous ? { ...previous, ...patch } : previous))
      try {
        const next = await window.visionFrame.settings.update(patch)
        setSettings(next)
        if (patch.outputDir) {
          setSelectedClipId(null)
          await loadClips()
        }
      } catch (error) {
        showToast(
          `Setting could not be saved: ${error instanceof Error ? error.message : String(error)}`,
          'error'
        )
        try {
          setSettings(await window.visionFrame.settings.get())
        } catch {
          // keep optimistic state
        }
      }
    },
    [loadClips, showToast]
  )

  const handleChooseOutputDir = useCallback(async () => {
    try {
      const next = await window.visionFrame.settings.chooseOutputDir()
      if (!next) return
      setSettings(next)
      setSelectedClipId(null)
      await loadClips()
      showToast('Output folder updated.', 'success')
    } catch (error) {
      showToast(
        `Output folder could not be changed: ${error instanceof Error ? error.message : String(error)}`,
        'error'
      )
    }
  }, [loadClips, showToast])

  const handleSelectPreset = useCallback(
    (preset: PresetId) => {
      void handleUpdateSettings({ preset })
    },
    [handleUpdateSettings]
  )

  const handleOpenFolder = useCallback(
    (folderPath: string) => {
      window.visionFrame.clips.openFolder(folderPath).catch((error: unknown) => {
        showToast(`Folder could not be opened: ${error instanceof Error ? error.message : String(error)}`, 'error')
      })
    },
    [showToast]
  )

  const handleReveal = useCallback(
    (targetPath: string) => {
      window.visionFrame.clips.reveal(targetPath).catch((error: unknown) => {
        showToast(`File could not be revealed: ${error instanceof Error ? error.message : String(error)}`, 'error')
      })
    },
    [showToast]
  )

  const handleOpenOutputFolder = useCallback(() => {
    if (settings) handleOpenFolder(settings.outputDir)
  }, [handleOpenFolder, settings])

  const handleCopyPrompt = useCallback(
    async (clip: ClipRecord) => {
      try {
        await window.visionFrame.clips.copyPrompt(clip.id)
        showToast('AI critique prompt copied — paste it into your coding agent.', 'success')
      } catch (error) {
        showToast(
          `Prompt could not be copied: ${error instanceof Error ? error.message : String(error)}`,
          'error'
        )
        throw error
      }
    },
    [showToast]
  )

  const handleDismissJob = useCallback((jobId: string) => {
    setJobs((previous) => {
      const next = { ...previous }
      delete next[jobId]
      return next
    })
  }, [])

  const handleCheckUpdates = useCallback(async () => {
    try {
      await window.visionFrame.updater.check()
      const next = await window.visionFrame.updater.getState()
      setUpdateState(next)
      if (next.status === 'not-available') {
        showToast('VisionFrame is up to date.', 'info')
      } else if (next.status === 'available') {
        showToast(`VisionFrame ${next.version ? `v${next.version}` : 'update'} is available.`, 'info')
      } else if (next.status === 'error') {
        showToast(next.error ?? 'Update check failed.', 'error')
      }
      await refreshDiagnostics()
    } catch (error) {
      showToast(
        `Update check failed: ${error instanceof Error ? error.message : String(error)}`,
        'error'
      )
    }
  }, [refreshDiagnostics, showToast])

  const handleInstallUpdate = useCallback(async () => {
    try {
      const applied = await window.visionFrame.updater.install()
      if (!applied) {
        showToast('Finish the active recording or conversion before installing the update.', 'info')
      }
    } catch (error) {
      showToast(`Update could not start: ${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  }, [showToast])

  const handleOpenRelease = useCallback(
    (url: string) => {
      window.visionFrame.shell.openExternal(url).catch((error: unknown) => {
        showToast(`Release page could not be opened: ${error instanceof Error ? error.message : String(error)}`, 'error')
      })
    },
    [showToast]
  )

  const handleUpdateAction = useCallback(async () => {
    const current = await window.visionFrame.updater.getState()
    setUpdateState(current)
    if (current.status === 'downloaded') {
      await handleInstallUpdate()
      return
    }
    if (current.status === 'downloading') {
      showToast(`Update downloading — ${current.percent ?? 0}%.`, 'info')
      return
    }
    if (current.status === 'available' && current.mode === 'manual' && current.releaseUrl) {
      handleOpenRelease(current.releaseUrl)
      return
    }
    if (current.status === 'available') {
      showToast('Update found — the download is queued until the studio is idle.', 'info')
    }
  }, [handleInstallUpdate, handleOpenRelease, showToast])

  const openDoctor = useCallback(() => {
    setDoctorSection('doctor')
    setDoctorOpen(true)
    void refreshDiagnostics()
  }, [refreshDiagnostics])

  const openSettings = useCallback(() => {
    setDoctorSection('settings')
    setDoctorOpen(true)
    void refreshDiagnostics()
  }, [refreshDiagnostics])

  const selectedClip = selectedClipId
    ? clips.find((clip) => clip.id === selectedClipId) ?? null
    : null

  const jobList = useMemo(() => Object.values(jobs), [jobs])
  const isConverting = jobList.some((job) => job.stage !== 'error' && job.stage !== 'complete')
  const interfaceBusy = recorder.isActive || isConverting

  if (bootError) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-obsidian px-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-live/30 bg-live/10">
          <AlertTriangle className="h-5 w-5 text-red-400" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-zinc-100">VisionFrame could not start</h1>
          <p className="mx-auto mt-1.5 max-w-[420px] text-[12px] leading-5 text-zinc-500">{bootError}</p>
        </div>
        <button type="button" onClick={() => window.location.reload()} className="btn-secondary">
          Retry
        </button>
      </div>
    )
  }

  if (!settings) {
    return (
      <div className="relative flex h-screen flex-col items-center justify-center gap-4 overflow-hidden bg-obsidian">
        <div className="pointer-events-none absolute h-72 w-72 rounded-full bg-accent/10 blur-[100px]" aria-hidden="true" />
        <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-indigo-400/30 bg-gradient-to-br from-accent via-indigo-600 to-indigo-800 shadow-glow">
          <Loader2 className="h-6 w-6 animate-spin text-white" aria-hidden="true" />
        </div>
        <div className="text-center">
          <p className="text-[14px] font-semibold tracking-[-0.02em] text-zinc-100">VisionFrame Studio</p>
          <p className="mt-1 text-[11px] text-zinc-500">Preparing the capture engine…</p>
        </div>
      </div>
    )
  }

  const presetSettings = settings

  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-obsidian text-zinc-100">
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -top-40 left-1/3 h-80 w-80 rounded-full bg-accent/[0.06] blur-[110px]" />
        <div className="absolute -bottom-48 right-0 h-96 w-96 rounded-full bg-indigo-500/[0.05] blur-[120px]" />
        <div
          className="absolute inset-0 opacity-[0.16]"
          style={{
            backgroundImage: 'radial-gradient(circle at 1px 1px, rgba(255,255,255,0.055) 1px, transparent 0)',
            backgroundSize: '26px 26px'
          }}
        />
      </div>

      <TopBar
        settings={presetSettings}
        diagnostics={diagnostics}
        updateState={updateState}
        busy={recorder.isActive}
        onChooseOutputDir={() => void handleChooseOutputDir()}
        onOpenOutputFolder={handleOpenOutputFolder}
        onSelectPreset={handleSelectPreset}
        onOpenDoctor={openDoctor}
        onOpenSettings={openSettings}
        onUpdateAction={() => void handleUpdateAction()}
      />

      <main className="relative z-10 grid min-h-0 flex-1 grid-cols-[minmax(0,42fr)_minmax(0,58fr)] gap-3 p-3 pt-2 xl:gap-4 xl:p-4 xl:pt-3">
        <CaptureStage
          settings={presetSettings}
          environment={environment}
          sources={sources}
          sourcesLoading={sourcesLoading}
          sourceHint={sourceHint}
          selectedSourceId={selectedSourceId}
          onSelectSource={setSelectedSourceId}
          onRefreshSources={() => void loadSources()}
          targetUrl={targetUrl}
          onTargetUrlChange={setTargetUrl}
          viewportTag={viewportTag}
          onViewportTagChange={setViewportTag}
          recorder={recorder}
          onUpdateSettings={(patch) => void handleUpdateSettings(patch)}
        />

        <LibraryPanel
          jobs={jobList}
          clips={clips}
          selectedClip={selectedClip}
          onSelectClip={setSelectedClipId}
          onBackToLibrary={() => setSelectedClipId(null)}
          onCopyPrompt={handleCopyPrompt}
          onOpenFolder={handleOpenFolder}
          onReveal={handleReveal}
          onDismissJob={handleDismissJob}
        />
      </main>

      <UpdateBanner
        state={updateState}
        hidden={interfaceBusy}
        onInstall={() => void handleInstallUpdate()}
        onOpenRelease={handleOpenRelease}
      />

      <DiagnosticsModal
        open={doctorOpen}
        initialSection={doctorSection}
        report={diagnostics}
        settings={presetSettings}
        updateState={updateState}
        onClose={() => setDoctorOpen(false)}
        onRefresh={refreshDiagnostics}
        onUpdateSettings={(patch) => void handleUpdateSettings(patch)}
        onChooseOutputDir={() => void handleChooseOutputDir()}
        onCheckUpdates={handleCheckUpdates}
        onInstallUpdate={() => void handleInstallUpdate()}
        onOpenRelease={() => {
          if (updateState.releaseUrl) handleOpenRelease(updateState.releaseUrl)
        }}
      />

      {toast && (
        <div
          key={toast.id}
          role={toast.tone === 'error' ? 'alert' : 'status'}
          className="fixed bottom-4 left-4 z-[60] max-w-[420px] animate-fade-up"
        >
          <div
            className={`flex items-start gap-2.5 rounded-xl border bg-[#111116]/95 px-3 py-2.5 shadow-2xl backdrop-blur-xl ${
              toast.tone === 'success'
                ? 'border-good/30'
                : toast.tone === 'error'
                  ? 'border-live/30'
                  : 'border-line'
            }`}
          >
            {toast.tone === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
            ) : toast.tone === 'error' ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
            ) : (
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent-bright" aria-hidden="true" />
            )}
            <p className="flex-1 text-[11.5px] leading-5 text-zinc-300">{toast.message}</p>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-white/5 hover:text-zinc-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-bright/70"
              aria-label="Dismiss notification"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
