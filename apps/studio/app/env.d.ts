/// <reference types="vite-plus/client" />

interface ImportMetaEnv {
  readonly VITE_AIS_PROXY_PATH?: string | undefined
  readonly VITE_DEV_USER_ID?: string | undefined
}

declare const __STACKS_VERSION__: string
declare var __E1_BAKED_STACK__: unknown

interface ImportMeta {
  readonly env: ImportMetaEnv
}
