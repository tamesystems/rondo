import { createRoot } from 'remix/component'
import { expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { ConnectorEditor } from './connector-editor.tsx'

const connection = 'CONN_PlantPrintGateway'

it('fits a long connection name within the editor at 1440 × 900', async () => {
  await page.viewport(1440, 900)
  const host = document.createElement('div')
  host.style.width = '640px'
  document.body.append(host)
  const root = createRoot(host)
  const onTestConnection = vi.fn(async () => undefined)

  try {
    root.render(
      <ConnectorEditor
        rawSnapshot={{ connectorType: 'rest', connectionName: connection, httpMethod: 'POST' }}
        onPatchWire={vi.fn()}
        onTestConnection={onTestConnection}
      />,
    )
    root.flush()

    const editor = host.querySelector<HTMLElement>('[data-component-editor-surface]')!
    const target = host.querySelector<HTMLElement>('[aria-label="Connector target"]')!
    const expectNoOverflow = () => {
      for (const region of [editor, target]) {
        expect(region.clientWidth).toBe(host.clientWidth)
        expect(
          region.scrollWidth,
          region.getAttribute('aria-label') ?? 'Connector editor',
        ).toBeLessThanOrEqual(region.clientWidth)
      }
    }

    expectNoOverflow()
    await expect
      .element(page.getByRole('switch', { name: 'Use connection sign-in', exact: true }))
      .toBeVisible()
    await page.getByRole('button', { name: 'Test connection', exact: true }).click()
    await expect
      .element(page.getByText(`Connected to ${connection}`, { exact: true }))
      .toBeVisible()
    expect(onTestConnection).toHaveBeenCalledExactlyOnceWith(connection)
    expectNoOverflow()
  } finally {
    root.dispose()
    host.remove()
    await page.viewport(1280, 800)
  }
})
