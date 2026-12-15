import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AppSettings,
  CaptureMarker,
  CaptureSource
} from '../../../shared/ipc'

export type RecorderPhase = 'idle' | 'starting' | 'recording' | 'paused' | 'stopping'
export type ToastTone = 'success' | 'error' | 'info'

export interface RecorderStartContext {
  targetUrl: string
  viewportTag: string
}

interface UseRecorderOptions {
  settings: AppSettings | null
  getSource: () => CaptureSource | undefined
  getContext: () => RecorderStartContext
  onToast: (message: string, tone?: ToastTone) => void
}

export interface RecorderController {
  phase: RecorderPhase
  elapsedMs: number
  markers: CaptureMarker[]
  error: string | null
  isActive: boolean
  start: () => Promise<void>
  stop: () => Promise<void>
  togglePause: () => Promise<void>
  flagMoment: (label?: string) => void
  clearError: () => void
}

const MIME_CANDIDATES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'video/webm'
  return MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? 'video/webm'
}

function bitrateFor(settings: AppSettings): number {
  const height = settings.captureResolution === '720p' ? 720 : settings.captureResolution === '1080p' ? 1080 : 1440
  const base = height >= 1080 ? (settings.captureFps >= 60 ? 16_000_000 : 10_000_000) : settings.captureFps >= 60 ? 9_000_000 : 6_000_000
  return base
}

async function createMixedAudioStream(
  displayStream: MediaStream,
  micEnabled: boolean
): Promise<{ stream: MediaStream; hasAudio: boolean; context: AudioContext | null; micStream: MediaStream | null }> {
  const displayAudioTracks = displayStream.getAudioTracks()
  let micStream: MediaStream | null = null

  if (micEnabled) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })
    } catch {
      micStream = null
    }
  }

  const micTracks = micStream?.getAudioTracks() ?? []
  if (displayAudioTracks.length === 0 && micTracks.length === 0) {
    return { stream: displayStream, hasAudio: false, context: null, micStream }
  }

  try {
    const context = new AudioContext()
    await context.resume()
    const destination = context.createMediaStreamDestination()

    for (const track of displayAudioTracks) {
      const source = context.createMediaStreamSource(new MediaStream([track]))
      source.connect(destination)
    }
    for (const track of micTracks) {
      const source = context.createMediaStreamSource(new MediaStream([track]))
      source.connect(destination)
    }

    const videoTracks = displayStream.getVideoTracks()
    const mixed = new MediaStream([...videoTracks, ...destination.stream.getAudioTracks()])
    return { stream: mixed, hasAudio: destination.stream.getAudioTracks().length > 0, context, micStream }
  } catch {
    // If WebAudio is unavailable, prefer whatever audio the display stream has.
    const fallback = new MediaStream([
      ...displayStream.getVideoTracks(),
      ...displayAudioTracks,
      ...micTracks
    ])
    return {
      stream: fallback,
      hasAudio: displayAudioTracks.length > 0 || micTracks.length > 0,
      context: null,
      micStream
    }
  }
}

export function useRecorder(options: UseRecorderOptions): RecorderController {
  const { settings } = options
  const [phase, setPhaseState] = useState<RecorderPhase>('idle')
  const [elapsedMs, setElapsedMs] = useState(0)
  const [markers, setMarkers] = useState<CaptureMarker[]>([])
  const [error, setError] = useState<string | null>(null)

  const phaseRef = useRef<RecorderPhase>('idle')
  const recorderRef = useRef<MediaRecorder | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const displayStreamRef = useRef<MediaStream | null>(null)
  const micStreamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const chunkChainRef = useRef<Promise<void>>(Promise.resolve())
  const chunkErrorRef = useRef<Error | null>(null)
  const markersRef = useRef<CaptureMarker[]>([])
  const elapsedRef = useRef(0)
  const segmentStartRef = useRef<number | null>(null)
  const accumulatedRef = useRef(0)
  const pausedRef = useRef(false)
  const audioPresentRef = useRef(false)
  const settingsRef = useRef<AppSettings | null>(settings)
  settingsRef.current = settings

  const setPhase = useCallback((next: RecorderPhase) => {
    phaseRef.current = next
    setPhaseState(next)
  }, [])

  const computeElapsed = useCallback((): number => {
    const running = segmentStartRef.current === null ? 0 : performance.now() - segmentStartRef.current
    return Math.max(0, Math.round(accumulatedRef.current + running))
  }, [])

  const updateElapsed = useCallback(() => {
    const value = computeElapsed()
    elapsedRef.current = value
    setElapsedMs(value)
  }, [computeElapsed])

  const stopMediaTracks = useCallback(() => {
    displayStreamRef.current?.getTracks().forEach((track) => track.stop())
    micStreamRef.current?.getTracks().forEach((track) => track.stop())
    displayStreamRef.current = null
    micStreamRef.current = null
    if (audioContextRef.current) {
      void audioContextRef.current.close().catch(() => undefined)
      audioContextRef.current = null
    }
  }, [])

  const resetTransport = useCallback(() => {
    segmentStartRef.current = null
    accumulatedRef.current = 0
    pausedRef.current = false
    elapsedRef.current = 0
    setElapsedMs(0)
  }, [])

  const start = useCallback(async () => {
    if (phaseRef.current !== 'idle') return
    const currentSettings = settingsRef.current
    if (!currentSettings) {
      setError('Settings are still loading. Try again in a moment.')
      return
    }

    setError(null)
    chunkErrorRef.current = null
    chunkChainRef.current = Promise.resolve()
    markersRef.current = []
    setMarkers([])
    resetTransport()
    setPhase('starting')

    const source = options.getSource()
    let sessionId: string | null = null

    try {
      const session = await window.visionFrame.capture.start({
        sourceId: source?.id,
        systemAudio: currentSettings.systemAudio,
        micEnabled: currentSettings.micEnabled,
        fps: currentSettings.captureFps,
        resolution: currentSettings.captureResolution,
        preset: currentSettings.preset,
        targetUrl: options.getContext().targetUrl,
        viewportTag: options.getContext().viewportTag,
        sourceName: source?.name
      })
      sessionId = session.sessionId
      sessionIdRef.current = session.sessionId

      const displayConstraints: DisplayMediaStreamOptions = {
        video: {
          frameRate: { ideal: currentSettings.captureFps },
          ...(currentSettings.captureResolution === '720p'
            ? { width: { ideal: 1280 }, height: { ideal: 720 } }
            : currentSettings.captureResolution === '1080p'
              ? { width: { ideal: 1920 }, height: { ideal: 1080 } }
              : {})
        },
        audio: currentSettings.systemAudio
      }

      let displayStream: MediaStream
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia(displayConstraints)
      } catch (captureError) {
        const name = captureError instanceof Error ? captureError.name : ''
        throw new Error(
          name === 'NotAllowedError'
            ? 'Screen selection was cancelled.'
            : `Could not start screen capture: ${
                captureError instanceof Error ? captureError.message : String(captureError)
              }`
        )
      }

      if (displayStream.getVideoTracks().length === 0) {
        displayStream.getTracks().forEach((track) => track.stop())
        throw new Error('The selected source did not provide a video track.')
      }
      for (const track of displayStream.getVideoTracks()) {
        try {
          track.contentHint = 'detail'
        } catch {
          // contentHint is advisory; older Chromium builds may ignore it.
        }
      }
      displayStreamRef.current = displayStream

      const mixed = await createMixedAudioStream(displayStream, currentSettings.micEnabled)
      audioContextRef.current = mixed.context
      micStreamRef.current = mixed.micStream
      audioPresentRef.current = mixed.hasAudio

      if (currentSettings.micEnabled && !mixed.micStream) {
        options.onToast('Microphone unavailable — continuing without voiceover.', 'info')
      }

      const mimeType = pickMimeType()
      const recorder = new MediaRecorder(mixed.stream, {
        mimeType,
        videoBitsPerSecond: bitrateFor(currentSettings)
      })
      recorderRef.current = recorder

      recorder.ondataavailable = (event: BlobEvent) => {
        if (!event.data || event.data.size === 0) return
        const blob = event.data
        const activeSessionId = sessionIdRef.current
        if (!activeSessionId) return

        chunkChainRef.current = chunkChainRef.current.then(async () => {
          const buffer = new Uint8Array(await blob.arrayBuffer())
          await window.visionFrame.capture.chunk({ sessionId: activeSessionId, data: buffer })
        }).catch((chunkError: unknown) => {
          chunkErrorRef.current =
            chunkError instanceof Error ? chunkError : new Error(String(chunkError))
        })
      }

      recorder.onerror = () => {
        chunkErrorRef.current = new Error('The browser media recorder reported an error.')
        setError('The media recorder hit an error. Stop the session to salvage what was captured.')
      }

      recorder.start(1000)
      segmentStartRef.current = performance.now()
      audioPresentRef.current = mixed.hasAudio
      setPhase('recording')
    } catch (startError) {
      const message = startError instanceof Error ? startError.message : String(startError)
      setError(message)
      options.onToast(message, 'error')
      if (sessionId) {
        try {
          await window.visionFrame.capture.cancel(sessionId)
        } catch {
          // best effort
        }
      }
      sessionIdRef.current = null
      stopMediaTracks()
      resetTransport()
      setPhase('idle')
    }
  }, [options, resetTransport, setPhase, stopMediaTracks])

  const stop = useCallback(async () => {
    if (phaseRef.current !== 'recording' && phaseRef.current !== 'paused') return
    const recorder = recorderRef.current
    const sessionId = sessionIdRef.current
    if (!recorder || !sessionId) {
      setPhase('idle')
      return
    }

    const durationMs = computeElapsed()
    elapsedRef.current = durationMs
    setPhase('stopping')
    segmentStartRef.current = null
    pausedRef.current = false

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          reject(new Error('The recorder did not stop in time.'))
        }, 8000)
        const finish = (): void => {
          window.clearTimeout(timeout)
          resolve()
        }
        recorder.addEventListener('stop', finish, { once: true })
        recorder.addEventListener('error', () => {
          window.clearTimeout(timeout)
          reject(new Error('The recorder failed while stopping.'))
        }, { once: true })

        try {
          recorder.requestData()
        } catch {
          // requestData can throw if already inactive
        }
        if (recorder.state !== 'inactive') {
          recorder.stop()
        } else {
          finish()
        }
      })

      await chunkChainRef.current
      if (chunkErrorRef.current) {
        throw new Error(`Recording data could not be saved: ${chunkErrorRef.current.message}`)
      }

      const context = options.getContext()
      await window.visionFrame.capture.finish({
        sessionId,
        elapsedMs: durationMs,
        fps: settingsRef.current?.captureFps ?? 30,
        markers: [...markersRef.current],
        targetUrl: context.targetUrl,
        viewportTag: context.viewportTag,
        audio: audioPresentRef.current
      })

      options.onToast('Capture saved — conversion queued.', 'success')
      setMarkers([])
      markersRef.current = []
    } catch (stopError) {
      const message = stopError instanceof Error ? stopError.message : String(stopError)
      setError(message)
      options.onToast(message, 'error')
    } finally {
      recorderRef.current = null
      sessionIdRef.current = null
      stopMediaTracks()
      resetTransport()
      setPhase('idle')
    }
  }, [computeElapsed, options, resetTransport, setPhase, stopMediaTracks])

  const togglePause = useCallback(async () => {
    const recorder = recorderRef.current
    if (!recorder) return
    const sessionId = sessionIdRef.current
    if (!sessionId) return

    if (recorder.state === 'recording') {
      recorder.pause()
      accumulatedRef.current = computeElapsed()
      segmentStartRef.current = null
      pausedRef.current = true
      setPhase('paused')
      updateElapsed()
      window.visionFrame.capture
        .tick({ sessionId, elapsedMs: accumulatedRef.current, paused: true })
        .catch(() => undefined)
      return
    }

    if (recorder.state === 'paused') {
      recorder.resume()
      segmentStartRef.current = performance.now()
      pausedRef.current = false
      setPhase('recording')
    }
  }, [computeElapsed, setPhase, updateElapsed])

  const flagMoment = useCallback((label?: string) => {
    if (phaseRef.current !== 'recording' && phaseRef.current !== 'paused') return
    const sessionId = sessionIdRef.current
    if (!sessionId) return

    const timestampMs = computeElapsed()
    const cleanLabel = (label ?? '').trim() || `Flag ${markersRef.current.length + 1}`
    const marker: CaptureMarker = { timestampMs, label: cleanLabel }
    const next = [...markersRef.current, marker]
    markersRef.current = next
    setMarkers(next)
    window.visionFrame.capture
      .markFlag({ sessionId, marker })
      .catch(() => undefined)
  }, [computeElapsed])

  // Live display timer, decoupled from IPC ticks.
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'paused') return
    const interval = window.setInterval(() => {
      if (phaseRef.current === 'recording' || phaseRef.current === 'paused') {
        updateElapsed()
      }
    }, 100)
    return () => window.clearInterval(interval)
  }, [phase, updateElapsed])

  // Tray clock needs a cheap once-per-second sync.
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'paused') return
    const interval = window.setInterval(() => {
      const sessionId = sessionIdRef.current
      if (!sessionId) return
      window.visionFrame.capture
        .tick({
          sessionId,
          elapsedMs: computeElapsed(),
          paused: pausedRef.current
        })
        .catch(() => undefined)
    }, 1000)
    return () => window.clearInterval(interval)
  }, [phase, computeElapsed])

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (phaseRef.current !== 'idle') {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  const actionsRef = useRef({ start, stop, togglePause, flagMoment })
  actionsRef.current = { start, stop, togglePause, flagMoment }
  const phaseForTrayRef = useRef(phase)
  phaseForTrayRef.current = phase

  useEffect(() => {
    const unsubscribe = window.visionFrame.capture.onTrayAction((action) => {
      if (action === 'flag') {
        actionsRef.current.flagMoment()
      } else if (action === 'toggle-pause') {
        void actionsRef.current.togglePause()
      } else if (action === 'stop') {
        void actionsRef.current.stop()
      } else if (action === 'toggle-recording') {
        if (phaseForTrayRef.current === 'idle') {
          void actionsRef.current.start()
        } else {
          void actionsRef.current.stop()
        }
      }
    })
    return unsubscribe
  }, [])

  useEffect(() => {
    return () => {
      const recorder = recorderRef.current
      const sessionId = sessionIdRef.current
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop()
        } catch {
          // ignore
        }
      }
      if (sessionId) {
        void window.visionFrame.capture.cancel(sessionId).catch(() => undefined)
      }
      displayStreamRef.current?.getTracks().forEach((track) => track.stop())
      micStreamRef.current?.getTracks().forEach((track) => track.stop())
      if (audioContextRef.current) {
        void audioContextRef.current.close().catch(() => undefined)
      }
    }
  }, [])

  return {
    phase,
    elapsedMs,
    markers,
    error,
    isActive: phase === 'recording' || phase === 'paused' || phase === 'starting' || phase === 'stopping',
    start,
    stop,
    togglePause,
    flagMoment,
    clearError: () => setError(null)
  }
}
