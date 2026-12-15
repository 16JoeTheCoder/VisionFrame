/// <reference types="vite/client" />
import type { VisionFrameApi } from '../../shared/ipc'

declare global {
  interface Window {
    visionFrame: VisionFrameApi
  }
}

export {}
