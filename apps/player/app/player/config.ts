import { parseLink, parseProxyPath, readSetting, type Environment } from '@tamesystems/rondo-host'

export interface Config {
  readonly aisProxyPath: string | undefined
  readonly devUserId: string | undefined
  readonly studioPageKey: string | undefined
  readonly studioUrl: string | undefined
}

export function parseConfig(environment: Environment): Config {
  return {
    aisProxyPath: parseProxyPath(environment),
    devUserId: readSetting(environment, 'VITE_DEV_USER_ID'),
    studioPageKey: readSetting(environment, 'VITE_STUDIO_PAGE_KEY'),
    studioUrl: parseLink(environment, 'VITE_STUDIO_URL'),
  }
}
