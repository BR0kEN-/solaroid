interface SolaroidRuntimeConfig {
  readonly apiUrl?: string
  readonly token?: string
}

declare global {
  interface Window {
    readonly __SOLAROID_RUNTIME_CONFIG__?: SolaroidRuntimeConfig
  }
}

const runtimeConfig = typeof window === 'undefined' ? undefined : window.__SOLAROID_RUNTIME_CONFIG__

export const APP_MODE = import.meta.env.VITE_APP_MODE ?? 'ha'
export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL ?? ''
export const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY ?? ''
export const API_PATH = import.meta.env.VITE_API_PATH ?? '/functions/v1/ingest'
export const API_URL = runtimeConfig?.apiUrl ?? (SUPABASE_URL ? `${SUPABASE_URL}${API_PATH}` : '')
export const RUNTIME_ACCESS_TOKEN = runtimeConfig?.token ?? ''
