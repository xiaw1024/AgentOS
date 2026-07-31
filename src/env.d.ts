/// <reference types="vite/client" />

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined
declare const MAIN_WINDOW_VITE_NAME: string
/// <reference types="vite/client" />

import type { DesktopBridge } from './shared/contracts'

declare global {
  interface Window {
    desktop: DesktopBridge
  }
}

export {}
