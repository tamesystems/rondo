/// <reference types="vite-plus/client" />

interface ImportMetaEnv {
  readonly VITE_AIS_PROXY_PATH?: string | undefined
  readonly VITE_DEV_USER_ID?: string | undefined
}

declare const __PLAYER_VERSION__: string

interface ImportMeta {
  readonly env: ImportMetaEnv
}
