import type { EnterpriseOneHost } from '@tamesystems/jde-jas'
import {
  createFakeHost as createBaseFakeHost,
  type FakeHostHandle,
  type FakeHostOptions,
  type FakeHostWindow,
} from '@tamesystems/jde-testing'

// Compatibility façade for `@tamesystems/rondo-host/testing`.
// Test doubles delegate to `@tamesystems/jde-testing` while preserving historical Rondo defaults
// (`USER1` / `User One` / `JPD920`) and `embeddedWindow(top)` for existing tests.

export {
  browseResponse,
  createFakeOrchestrationClient,
  createMockFetch,
  embeddedHostWindow,
  type BrowseResponseOptions,
  type FakeAisProxy,
  type FakeClientOptions,
  type FakeEmbeddedWindow,
  type FakeHandler,
  type FakeHostHandle,
  type FakeHostOptions,
  type FakeHostWindow,
  type FakeOrchestrationClientHandle,
  type HostCallback,
  type MockFetchHandle,
  type MockFetchHandler,
  type MockFetchRequest,
  type MockFetchResponseSpec,
  type RecordedAppLaunch,
  type RecordedCall,
  type RecordedPageLaunch,
  type RecordedServiceCall,
  type RecordedUbeLaunch,
} from '@tamesystems/jde-testing'

export interface RondoFakeHostHandle extends Omit<FakeHostHandle, 'host'> {
  readonly host: FakeHostWindow & EnterpriseOneHost
}

/** A fake EnterpriseOne top window (`top.AISProxy` + identity getters) matching live Tools 9.2.26.2. */
export function createFakeHost(options: FakeHostOptions = {}): RondoFakeHostHandle {
  const handle = createBaseFakeHost({
    userId: 'USER1',
    userName: 'User One',
    environment: 'JPD920',
    ...options,
  })
  if (options.role === undefined) {
    delete handle.host.getRole
  }
  return {
    ...handle,
    host: handle.host as FakeHostWindow & EnterpriseOneHost,
  }
}

/** A page's own `window`, embedded inside the given `top` window. */
export function embeddedWindow(top: unknown): Window {
  return { top } as unknown as Window
}
