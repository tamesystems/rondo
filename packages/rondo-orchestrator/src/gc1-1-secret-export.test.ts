import { describe, expect, it } from 'vite-plus/test'

import { assertComponentExportAllowed } from './connection-editor-model.ts'

describe('M8 / GC-1.1 connector & component secret export guard', () => {
  it('blocks exporting connector snapshots containing masked or plaintext secrets', () => {
    expect(() =>
      assertComponentExportAllowed('connector', {
        serviceRequest: {
          connectorRequest: {
            connectionName: 'CONN_EXT',
            headers: [{ name: 'Authorization', value: 'Bearer live-secret-123' }],
          },
        },
      }),
    ).toThrow(/masked or plaintext secrets/)

    expect(() =>
      assertComponentExportAllowed('connector', {
        serviceRequest: {
          connectorRequest: {
            password: '********',
          },
        },
      }),
    ).toThrow(/masked or plaintext secrets/)
  })

  it('allows exporting connector snapshots with no secrets and safe OMW fields like tokenProjectName', () => {
    expect(() =>
      assertComponentExportAllowed('connector', {
        tokenProjectName: 'PRJ_OMW_42',
        serviceRequest: {
          connectorRequest: {
            connectionName: 'CONN_EXT',
            endpoint: '/api/orders',
          },
        },
      }),
    ).not.toThrow()
  })
})
