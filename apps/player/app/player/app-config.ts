import { parseConfig } from './config.ts'

export const buildVersion = __PLAYER_VERSION__

export const config = parseConfig({
  VITE_AIS_PROXY_PATH: import.meta.env.DEV ? import.meta.env.VITE_AIS_PROXY_PATH : undefined,
  VITE_DEV_USER_ID: import.meta.env.DEV ? import.meta.env.VITE_DEV_USER_ID : undefined,
  VITE_STUDIO_PAGE_KEY: import.meta.env.VITE_STUDIO_PAGE_KEY,
  VITE_STUDIO_URL: import.meta.env.VITE_STUDIO_URL,
})
