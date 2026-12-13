/// <reference types="vite-plus/client" />

interface ImportMetaEnv {
  readonly VITE_AIS_PROXY_PATH?: string | undefined
  readonly VITE_DEV_USER_ID?: string | undefined
  readonly VITE_STUDIO_PAGE_KEY?: string | undefined
  readonly VITE_STUDIO_URL?: string | undefined
}

declare const __PLAYER_VERSION__: string

interface ImportMeta {
  readonly env: ImportMetaEnv
}
