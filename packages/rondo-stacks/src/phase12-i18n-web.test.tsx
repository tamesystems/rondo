// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import type { StackSpec } from './spec.ts'
import { StackRenderer } from './StackRenderer.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function buildLocalizedSpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'localized-receipt',
      title: 'PO Receipt',
      subtitle: 'Receive goods',
      translations: {
        S: {
          'meta.title': 'Recepción de OC',
          'card.main.title': 'Principal',
          'card.main.description': 'Escanear y recibir artículos',
          'field.item.label': 'Artículo',
          'button.submit.label': 'Confirmar Recepción',
          'column.qty.label': 'Cantidad',
        },
      },
    },
    initialState: {
      item: 'WIDGET-100',
      shipDate: '2026-04-15',
      rows: [{ item: 'WIDGET-100', qty: 1234.5, dueDate: '2026-04-15' }],
    },
    initialCard: 'main',
    orchestrations: {},
    cards: [
      {
        id: 'main',
        title: 'Main',
        description: 'Scan and receive items',
        blocks: [
          {
            kind: 'form',
            id: 'f1',
            fields: [{ id: 'item', kind: 'text', label: 'Item Number', stateKey: 'item' }],
            actions: [
              {
                id: 'submit',
                label: 'Confirm Receipt',
                variant: 'primary',
                actions: [{ type: 'setState', key: 'done', value: true }],
              },
            ],
          },
          {
            kind: 'facts',
            id: 'facts1',
            items: [{ label: 'Ship Date', value: { $state: 'shipDate' }, format: 'date' }],
          },
          {
            kind: 'table',
            id: 't1',
            title: 'Receipt Lines',
            rowsPath: 'rows',
            columns: [
              { key: 'item', label: 'Item' },
              { key: 'qty', label: 'Quantity', format: 'number' },
              { key: 'dueDate', label: 'Due Date', format: 'date' },
            ],
          },
        ],
      },
      {
        id: 'summary',
        title: 'Summary',
        blocks: [],
      },
    ],
  }
}

describe('Phase 12 — Web StackRenderer live i18n and JDE userInfo formatting', () => {
  const containers: HTMLElement[] = []

  afterEach(() => {
    for (const el of containers.splice(0)) {
      el.remove()
    }
  })

  it('applies meta.translations by JDE LNGP/BCP-47 locale and formats dates/numbers per JDE userInfo', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    containers.push(container)

    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: {
        userId: 'OP_ES',
        locale: 'es-MX',
        dateFormat: 'DMY',
        decimalFormat: ',',
      },
      client,
    }
    const root = createRoot(container)
    root.render(<StackRenderer effectMode="live" enterpriseOne={e1} spec={buildLocalizedSpec()} />)
    root.flush()

    const text = container.textContent ?? ''
    expect(text).toContain('Principal')
    expect(text).toContain('Escanear y recibir artículos')
    expect(text).toContain('Artículo')
    expect(text).toContain('Confirmar Recepción')
    expect(text).toContain('15/04/2026')
    expect(text).toContain('1.234,5')
  })

  it('keeps raw authoring labels in Design mode even when user locale has translations', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    containers.push(container)

    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'BA_ES', locale: 'es-MX', dateFormat: 'DMY', decimalFormat: ',' },
      client,
    }
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="design"
        editor={{
          activeCardId: 'main',
        }}
        enterpriseOne={e1}
        spec={buildLocalizedSpec()}
      />,
    )
    root.flush()

    const text = container.textContent ?? ''
    expect(text).toContain('Item Number')
    expect(text).toContain('Confirm Receipt')
    expect(text).not.toContain('Confirmar Recepción')
  })
})
