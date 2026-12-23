// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  applyStackPatch,
  lintStackSpec,
  walkBlockTree,
  type ActionButtonSpec,
  type FormFieldSpec,
  type OrchestrationBinding,
  type StackCard,
  type StackPatch,
  type StackSpec,
  type TableColumnSpec,
} from '@tamesystems/rondo-stacks'

import {
  renderActionInspector,
  renderBlockInspector,
  renderCardInspector,
  renderColumnInspector,
  renderFieldInspector,
  renderOrchestrationInspector,
  renderStackMetaInspector,
  ScriptInspectorPanel,
  type InspectorEnv,
  type StackLifecycleActions,
} from './InspectorParts.tsx'

const originalInsertRule = Reflect.get(CSSStyleSheet.prototype, 'insertRule') as (
  rule: string,
  index?: number,
) => number
CSSStyleSheet.prototype.insertRule = function safeInsertRule(rule: string, index?: number) {
  try {
    return originalInsertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.innerHTML = ''
})

function mount(render: () => unknown): {
  readonly host: HTMLDivElement
  readonly root: ReturnType<typeof createRoot>
} {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(render() as never)
  root.flush()
  return { host, root }
}

function setInputValue(el: HTMLInputElement, value: string): void {
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(el: HTMLSelectElement, value: string): void {
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function findButton(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  const buttons = Array.from(host.querySelectorAll('button'))
  return (
    buttons.find((btn) => btn.textContent?.trim() === text) ??
    buttons.find((btn) => btn.textContent?.includes(text))
  )
}

function applyChecked(spec: StackSpec, patch: StackPatch): StackSpec {
  const result = applyStackPatch(spec, patch)
  expect(result.ok, result.ok ? '' : result.errors.join('; ')).toBe(true)
  if (!result.ok) {
    throw new Error(result.errors.join('; '))
  }
  return result.spec
}

function collectButtonIds(card: StackCard): string[] {
  const ids: string[] = []
  walkBlockTree(card.blocks, (block) => {
    if (block.kind === 'form') {
      ids.push(...block.actions.map((b) => b.id))
    } else if (block.kind === 'actions') {
      ids.push(...block.buttons.map((b) => b.id))
    }
  })
  return ids
}

function makeBaseSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'slice-3c1', title: 'Lossless Inspector Test' },
    orchestrations: {
      mutOrch: {
        name: 'ORCH_UPDATE_ORDER',
        label: 'Update Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmMessage: 'Update order in JDE?',
      },
      queryOrch: {
        name: 'ORCH_LOAD_ORDERS',
        label: 'Load Orders',
        mode: 'query',
        inputFormat: 'inputs',
        declaredInputs: [{ name: 'Branch_Plant', type: 'string' }],
      },
      dsOrders: {
        name: 'DATASERVICE_F4201',
        label: 'Sales Order Header',
        mode: 'query',
        inputFormat: 'inputs',
        dataService: {
          targetName: 'F4201',
          targetType: 'table',
          queryConditions: [
            { field: 'MCU', operator: 'EQUAL', valueInput: 'filter_1' },
            { field: 'DCTO', operator: 'EQUAL', valueInput: 'filter_2' },
          ],
          orderBy: [
            { field: 'TRDJ', direction: 'DESC' },
            { field: 'DOCO', direction: 'ASC' },
          ],
        },
      },
    },
    scripts: {
      mutScript: {
        label: 'Post Hold Release',
        code: 'setState("done", true)',
        mutates: true,
        confirmMessage: 'Release hold?',
      },
      roScript: {
        label: 'Compute Summary',
        code: 'setState("summary", "ok")',
        mutates: false,
      },
    },
    initialState: { branch: '00030', initFlag: '', afterFlag: '' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        onEnter: [
          { type: 'setState', key: 'initFlag', value: 'before' },
          {
            type: 'callOrchestration',
            binding: 'queryOrch',
            inputs: {},
            targetStateKey: 'queryOrchResult',
          },
          { type: 'setState', key: 'afterFlag', value: 'after' },
        ],
        blocks: [
          {
            kind: 'form',
            id: 'f1',
            fields: [
              {
                id: 'fld-branch',
                label: 'Branch / Plant',
                kind: 'text',
                stateKey: 'branch',
                onChange: [
                  {
                    type: 'callOrchestration',
                    binding: 'queryOrch',
                    inputs: {},
                    targetStateKey: 'queryOrchResult',
                  },
                  { type: 'runScript', scriptId: 'roScript' },
                ],
              },
            ],
            actions: [
              {
                id: 'btn-manual',
                label: 'Run Manual',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'queryOrch',
                    inputs: {},
                  },
                  { type: 'runScript', scriptId: 'roScript' },
                ],
              },
            ],
          },
          {
            kind: 'table',
            id: 'tbl-1',
            title: 'Orders',
            rowsPath: 'queryOrchResult',
            columns: [
              { key: 'DOCO', label: 'Order #' },
              { key: 'DCTO', label: 'Type' },
              {
                key: 'orderRef',
                label: 'Order Ref',
                template: '{{DOCO}}-{{DCTO}}',
                editType: 'number',
              },
            ],
            rowRules: [
              {
                id: 'row-rule-1',
                tone: 'warning',
                label: 'First rule',
                when: { op: 'eq', left: { $item: 'DCTO' }, right: 'SO' },
              },
              {
                id: 'row-rule-2',
                tone: 'danger',
                label: 'Second rule',
                when: { op: 'eq', left: { $item: 'DCTO' }, right: 'SH' },
              },
            ],
          },
        ],
      },
    ],
  }
}

function makeEnv(
  spec: StackSpec,
  patches: StackPatch[],
  tab: InspectorEnv['tab'] = 'setup',
  stackActions?: StackLifecycleActions,
): InspectorEnv {
  return {
    spec,
    tab,
    onPatch: (patch) => patches.push(patch),
    onSelect: () => {},
    stackActions,
  }
}

describe('InspectorParts lossless spec patching & controls (Slice 3C-1)', () => {
  it('AT1: preserves sibling non-orchestration onEnter steps across edit, add, and delete', () => {
    const spec = makeBaseSpec()
    const card = spec.cards[0]!

    // Edit auto-load lookup at original index 1
    const editPatches: StackPatch[] = []
    const { host: editHost } = mount(() =>
      renderCardInspector(card, makeEnv(spec, editPatches, 'setup')),
    )
    const targetInput = editHost.querySelector('#insp-card-onload-target-0') as HTMLInputElement
    expect(targetInput).not.toBeNull()
    setInputValue(targetInput, 'ordersList')
    expect(editHost.querySelector('#insp-card-onload-target-0-hint')?.textContent).toBe(
      'For example queryOrchResult.',
    )
    expect(targetInput.hasAttribute('placeholder')).toBe(false)
    expect(editPatches).toHaveLength(1)
    const editedSpec = applyChecked(spec, editPatches[0]!)
    expect(editedSpec.cards[0]!.onEnter).toEqual([
      { type: 'setState', key: 'initFlag', value: 'before' },
      {
        type: 'callOrchestration',
        binding: 'queryOrch',
        inputs: {},
        targetStateKey: 'ordersList',
      },
      { type: 'setState', key: 'afterFlag', value: 'after' },
    ])

    // Add a second auto-load lookup
    const addPatches: StackPatch[] = []
    const { host: addHost } = mount(() =>
      renderCardInspector(card, makeEnv(spec, addPatches, 'setup')),
    )
    const addBtn = findButton(addHost, '+ Add auto-load lookup')
    expect(addBtn).toBeDefined()
    addBtn!.click()
    expect(addPatches).toHaveLength(1)
    const addedSpec = applyChecked(spec, addPatches[0]!)
    expect(addedSpec.cards[0]!.onEnter).toHaveLength(4)
    expect(addedSpec.cards[0]!.onEnter![0]).toEqual({
      type: 'setState',
      key: 'initFlag',
      value: 'before',
    })
    expect(addedSpec.cards[0]!.onEnter![2]).toEqual({
      type: 'setState',
      key: 'afterFlag',
      value: 'after',
    })
    expect(addedSpec.cards[0]!.onEnter![3]).toMatchObject({
      type: 'callOrchestration',
      binding: 'queryOrch',
    })

    // Delete the only auto-load lookup — non-orchestration steps must survive
    const delPatches: StackPatch[] = []
    const { host: delHost } = mount(() =>
      renderCardInspector(card, makeEnv(spec, delPatches, 'setup')),
    )
    const delBtn = delHost.querySelector(
      'button[aria-label="Remove auto-load lookup 1"]',
    ) as HTMLButtonElement | null
    expect(delBtn).not.toBeNull()
    delBtn!.click()
    expect(delPatches).toHaveLength(1)
    const deletedSpec = applyChecked(spec, delPatches[0]!)
    expect(deletedSpec.cards[0]!.onEnter).toEqual([
      { type: 'setState', key: 'initFlag', value: 'before' },
      { type: 'setState', key: 'afterFlag', value: 'after' },
    ])
  })

  it('AT2: preserves secondary orderBy sort keys when editing column, direction, or clearing primary column', () => {
    const spec = makeBaseSpec()
    const dsBinding = spec.orchestrations.dsOrders!

    // Edit primary sort column
    const colPatches: StackPatch[] = []
    const { host: colHost } = mount(() =>
      renderOrchestrationInspector('dsOrders', dsBinding, 'main', makeEnv(spec, colPatches)),
    )
    const sortField = colHost.querySelector('#insp-ds-orderby-field') as HTMLInputElement
    expect(sortField).not.toBeNull()
    setInputValue(sortField, 'otot')
    expect(colPatches).toHaveLength(1)
    const afterCol = applyChecked(spec, colPatches[0]!)
    expect(afterCol.orchestrations.dsOrders!.dataService!.orderBy).toEqual([
      { field: 'OTOT', direction: 'DESC' },
      { field: 'DOCO', direction: 'ASC' },
    ])

    // Edit primary sort direction
    const dirPatches: StackPatch[] = []
    const { host: dirHost } = mount(() =>
      renderOrchestrationInspector('dsOrders', dsBinding, 'main', makeEnv(spec, dirPatches)),
    )
    const sortDir = dirHost.querySelector('#insp-ds-orderby-dir') as HTMLSelectElement
    expect(sortDir).not.toBeNull()
    setSelectValue(sortDir, 'ASC')
    expect(dirPatches).toHaveLength(1)
    const afterDir = applyChecked(spec, dirPatches[0]!)
    expect(afterDir.orchestrations.dsOrders!.dataService!.orderBy).toEqual([
      { field: 'TRDJ', direction: 'ASC' },
      { field: 'DOCO', direction: 'ASC' },
    ])

    // Clear primary sort column — secondary key stays intact
    const clearPatches: StackPatch[] = []
    const { host: clearHost } = mount(() =>
      renderOrchestrationInspector('dsOrders', dsBinding, 'main', makeEnv(spec, clearPatches)),
    )
    const clearField = clearHost.querySelector('#insp-ds-orderby-field') as HTMLInputElement
    setInputValue(clearField, '')
    expect(clearPatches).toHaveLength(1)
    const afterClear = applyChecked(spec, clearPatches[0]!)
    expect(afterClear.orchestrations.dsOrders!.dataService!.orderBy).toEqual([
      { field: 'DOCO', direction: 'ASC' },
    ])
  })

  it('AT3: collects a non-empty column before adding a Data Service filter, allocates unique valueInput, and offers CONTAINS', () => {
    let spec = makeBaseSpec()
    const patches: StackPatch[] = []
    const { host, root } = mount(() =>
      renderOrchestrationInspector(
        'dsOrders',
        spec.orchestrations.dsOrders!,
        'main',
        makeEnv(spec, patches),
      ),
    )

    // Existing operator select must include CONTAINS alongside STR_CONTAIN
    const opSelect = host.querySelector('#insp-ds-cond-op-0') as HTMLSelectElement
    expect(opSelect).not.toBeNull()
    const opValues = Array.from(opSelect.options).map((o) => o.value)
    expect(opValues).toContain('STR_CONTAIN')
    expect(opValues).toContain('CONTAINS')

    // Delete first filter (filter_1), leaving surviving filter_2
    const removeFilterBtn = host.querySelectorAll('button')
    const firstTrashBtn = Array.from(removeFilterBtn).find((btn) =>
      btn.closest('div')?.textContent?.includes('Filter 1'),
    )
    expect(firstTrashBtn).toBeDefined()
    firstTrashBtn!.click()
    expect(patches).toHaveLength(1)
    spec = applyChecked(spec, patches.pop()!)
    expect(spec.orchestrations.dsOrders!.dataService!.queryConditions).toEqual([
      { field: 'DCTO', operator: 'EQUAL', valueInput: 'filter_2' },
    ])

    // Re-render with surviving [filter_2]
    root.render(
      renderOrchestrationInspector(
        'dsOrders',
        spec.orchestrations.dsOrders!,
        'main',
        makeEnv(spec, patches),
      ) as never,
    )
    root.flush()

    // Clicking "+ Add filter" must NOT immediately emit a schema-invalid { field: '' } patch
    const openAddBtn = findButton(host, '+ Add filter')
    expect(openAddBtn).toBeDefined()
    openAddBtn!.click()
    root.flush()
    expect(patches).toHaveLength(0)

    // Draft inputs appear and confirm button is disabled while field is blank
    const draftField = host.querySelector('#insp-ds-cond-field-draft') as HTMLInputElement | null
    const draftOp = host.querySelector('#insp-ds-cond-op-draft') as HTMLSelectElement | null
    const confirmBtn = findButton(host, 'Add filter')
    expect(draftField).not.toBeNull()
    expect(draftOp).not.toBeNull()
    expect(confirmBtn).toBeDefined()
    expect(confirmBtn!.disabled).toBe(true)

    // Enter a valid JDE column and pick CONTAINS, then confirm
    setInputValue(draftField!, 'VR01')
    root.flush()
    setSelectValue(draftOp!, 'CONTAINS')
    root.flush()

    const enabledConfirm = findButton(host, 'Add filter')
    expect(enabledConfirm!.disabled).toBe(false)
    enabledConfirm!.click()
    root.flush()

    expect(patches).toHaveLength(1)
    const nextSpec = applyChecked(spec, patches[0]!)
    const nextConditions = nextSpec.orchestrations.dsOrders!.dataService!.queryConditions!
    expect(nextConditions).toHaveLength(2)
    expect(nextConditions[1]).toMatchObject({
      field: 'VR01',
      operator: 'CONTAINS',
    })
    expect(nextConditions[1]!.valueInput).not.toBe('filter_2')
    expect(nextConditions[1]!.valueInput).toMatch(/^filter_\d+$/)
  })

  it('AT4: restricts field.onChange editor to read-only actions/bindings while manual button editor keeps mutation choices', () => {
    const spec = makeBaseSpec()
    const formBlock = spec.cards[0]!.blocks[0]!
    if (formBlock.kind !== 'form') {
      throw new Error('Expected form block')
    }
    const field: FormFieldSpec = formBlock.fields[0]!
    const manualButton: ActionButtonSpec = formBlock.actions[0]!

    // Field onChange inspector (advanced tab)
    const chgPatches: StackPatch[] = []
    const { host: chgHost } = mount(() =>
      renderFieldInspector('main', 'f1', field, makeEnv(spec, chgPatches, 'advanced')),
    )

    const chgOrchSelect = chgHost.querySelector(
      `#insp-step-fld-chg-${field.id}-0-orch`,
    ) as HTMLSelectElement | null
    expect(chgOrchSelect).not.toBeNull()
    const chgOrchValues = Array.from(chgOrchSelect!.options).map((o) => o.value)
    expect(chgOrchValues).toContain('queryOrch')
    expect(chgOrchValues).not.toContain('mutOrch')

    const chgScriptSelect = chgHost.querySelector(
      `#insp-step-fld-chg-${field.id}-1-script`,
    ) as HTMLSelectElement | null
    expect(chgScriptSelect).not.toBeNull()
    const chgScriptValues = Array.from(chgScriptSelect!.options).map((o) => o.value)
    expect(chgScriptValues).toContain('roScript')
    expect(chgScriptValues).not.toContain('mutScript')

    // Mutating host/UBE/email/invite toolbar buttons are omitted on onChange
    expect(findButton(chgHost, '+ Run UBE')).toBeUndefined()
    expect(findButton(chgHost, '+ E1 Email')).toBeUndefined()
    expect(findButton(chgHost, '+ E1 Invite')).toBeUndefined()

    // Clicking + Run orchestration inserts a read-only query binding (zero MUTATION_ON_CHANGE)
    const addOrchBtn = findButton(chgHost, '+ Run orchestration')
    expect(addOrchBtn).toBeDefined()
    addOrchBtn!.click()
    expect(chgPatches).toHaveLength(1)
    const afterOrchAdd = applyChecked(spec, chgPatches.pop()!)
    expect(lintStackSpec(afterOrchAdd).filter((f) => f.code === 'MUTATION_ON_CHANGE')).toEqual([])

    // Clicking + Run script inserts a read-only script (zero MUTATION_ON_CHANGE)
    const addScriptBtn = findButton(chgHost, '+ Run script')
    expect(addScriptBtn).toBeDefined()
    addScriptBtn!.click()
    expect(chgPatches).toHaveLength(1)
    const afterScriptAdd = applyChecked(spec, chgPatches.pop()!)
    expect(lintStackSpec(afterScriptAdd).filter((f) => f.code === 'MUTATION_ON_CHANGE')).toEqual([])

    // Manual button inspector retains full mutation choices and toolbar buttons
    const btnPatches: StackPatch[] = []
    const { host: btnHost } = mount(() =>
      renderActionInspector('main', 'f1', manualButton, makeEnv(spec, btnPatches, 'setup')),
    )
    const manualOrchSelect = btnHost.querySelector('#insp-step-0-orch') as HTMLSelectElement | null
    expect(manualOrchSelect).not.toBeNull()
    expect(Array.from(manualOrchSelect!.options).map((o) => o.value)).toContain('mutOrch')

    const manualScriptSelect = btnHost.querySelector(
      '#insp-step-1-script',
    ) as HTMLSelectElement | null
    expect(manualScriptSelect).not.toBeNull()
    expect(Array.from(manualScriptSelect!.options).map((o) => o.value)).toContain('mutScript')

    expect(findButton(btnHost, '+ Run UBE')).toBeDefined()
    expect(findButton(btnHost, '+ E1 Email')).toBeDefined()
    expect(findButton(btnHost, '+ E1 Invite')).toBeDefined()
  })

  it('AT5: allocates unique IDs for row rules after deletion and repeated Create input form / Add button to card clicks', () => {
    // Part A: row rules after deleting row-rule-1
    let spec = makeBaseSpec()
    const patches: StackPatch[] = []
    const getTable = () => {
      const b = spec.cards[0]!.blocks[1]!
      if (b.kind !== 'table') {
        throw new Error('Expected table block')
      }
      return b
    }

    const { host: tblHost, root: tblRoot } = mount(() =>
      renderBlockInspector('main', getTable(), makeEnv(spec, patches, 'setup')),
    )
    const removeRule1 = tblHost.querySelector(
      'button[aria-label="Remove row rule 1"]',
    ) as HTMLButtonElement | null
    expect(removeRule1).not.toBeNull()
    removeRule1!.click()
    spec = applyChecked(spec, patches.pop()!)
    expect(getTable().rowRules!.map((r) => r.id)).toEqual(['row-rule-2'])

    tblRoot.render(
      renderBlockInspector('main', getTable(), makeEnv(spec, patches, 'setup')) as never,
    )
    tblRoot.flush()

    const addRuleBtn = findButton(tblHost, '+ Add rule')
    expect(addRuleBtn).toBeDefined()
    addRuleBtn!.click()
    spec = applyChecked(spec, patches.pop()!)
    const ruleIds = getTable().rowRules!.map((r) => r.id)
    expect(ruleIds).toHaveLength(2)
    expect(new Set(ruleIds).size).toBe(2)

    // Part B: clicking Create input form twice allocates distinct block/button/field IDs
    const binding: OrchestrationBinding = spec.orchestrations.queryOrch!
    const { host: orchHost, root: orchRoot } = mount(() =>
      renderOrchestrationInspector('queryOrch', binding, 'main', makeEnv(spec, patches, 'setup')),
    )

    findButton(orchHost, 'Create input form (1)')!.click()
    spec = applyChecked(spec, patches.pop()!)
    orchRoot.render(
      renderOrchestrationInspector(
        'queryOrch',
        binding,
        'main',
        makeEnv(spec, patches, 'setup'),
      ) as never,
    )
    orchRoot.flush()

    findButton(orchHost, 'Create input form (1)')!.click()
    spec = applyChecked(spec, patches.pop()!)

    const formBlocks = spec.cards[0]!.blocks.filter((b) => b.kind === 'form')
    expect(formBlocks).toHaveLength(3)
    expect(new Set(formBlocks.map((b) => b.id)).size).toBe(3)
    const allButtonIdsAfterForms = collectButtonIds(spec.cards[0]!)
    expect(new Set(allButtonIdsAfterForms).size).toBe(allButtonIdsAfterForms.length)

    // Part C: clicking Add button to card twice on orchestration allocates distinct button IDs
    orchRoot.render(
      renderOrchestrationInspector(
        'queryOrch',
        binding,
        'main',
        makeEnv(spec, patches, 'setup'),
      ) as never,
    )
    orchRoot.flush()
    findButton(orchHost, 'Add button to card')!.click()
    spec = applyChecked(spec, patches.pop()!)

    orchRoot.render(
      renderOrchestrationInspector(
        'queryOrch',
        binding,
        'main',
        makeEnv(spec, patches, 'setup'),
      ) as never,
    )
    orchRoot.flush()
    findButton(orchHost, 'Add button to card')!.click()
    spec = applyChecked(spec, patches.pop()!)

    const btnIdsAfterOrch = collectButtonIds(spec.cards[0]!)
    expect(new Set(btnIdsAfterOrch).size).toBe(btnIdsAfterOrch.length)

    // Part D: clicking Add button to card twice on ScriptInspectorPanel allocates distinct button IDs
    const roScript = spec.scripts!.roScript!
    const { host: scriptHost, root: scriptRoot } = mount(() => (
      <ScriptInspectorPanel
        scriptId="roScript"
        script={roScript}
        activeCardId="main"
        env={makeEnv(spec, patches, 'setup')}
      />
    ))
    findButton(scriptHost, 'Add button to card')!.click()
    spec = applyChecked(spec, patches.pop()!)

    scriptRoot.render(
      <ScriptInspectorPanel
        scriptId="roScript"
        script={roScript}
        activeCardId="main"
        env={makeEnv(spec, patches, 'setup')}
      />,
    )
    scriptRoot.flush()
    findButton(scriptHost, 'Add button to card')!.click()
    spec = applyChecked(spec, patches.pop()!)

    const btnIdsAfterScript = collectButtonIds(spec.cards[0]!)
    expect(new Set(btnIdsAfterScript).size).toBe(btnIdsAfterScript.length)
  })

  it('keeps examples alongside populated row bindings and editable dropdown choices', () => {
    const spec = makeBaseSpec()
    const table = spec.cards[0]!.blocks[1]!
    if (table.kind !== 'table') {
      throw new Error('Expected an orders table')
    }
    const patches: StackPatch[] = []
    const env = makeEnv(spec, patches)
    const { host } = mount(() =>
      renderBlockInspector('main', { ...table, selectStateKey: 'currentOrder' }, env),
    )
    expect(
      host.querySelector('[data-bind-data-picker="insp-tbl-select-key"]')?.textContent,
    ).toContain('selectedOrder')
    const { host: column } = mount(() =>
      renderColumnInspector(
        'main',
        table.id,
        {
          key: 'DCTO',
          label: 'Type',
          editable: true,
          editType: 'select',
          editOptions: [{ value: 'SO', label: 'Sales order' }],
        },
        env,
      ),
    )
    const choices = column.querySelector<HTMLTextAreaElement>('#insp-col-editoptions')!
    expect(choices.value).toBe('SO=Sales order')
    expect(choices.getAttribute('aria-describedby')).toBe('insp-col-editoptions-hint')
    choices.value = 'APPR=Approved\nHOLD=Keep on hold'
    choices.dispatchEvent(new Event('input', { bubbles: true }))
    expect(patches).toEqual([
      {
        op: 'updateTableColumn',
        cardId: 'main',
        tableId: table.id,
        columnKey: 'DCTO',
        patch: {
          editOptions: [
            { value: 'APPR', label: 'Approved' },
            { value: 'HOLD', label: 'Keep on hold' },
          ],
        },
      },
    ])
    expect(column.querySelector('#insp-col-editoptions-hint')?.textContent).toContain(
      'APPR=Approved',
    )
  })

  it('AT6: omits dead inline-edit validation controls on template columns and dead file input fallback in renderStackMetaInspector', () => {
    const spec = makeBaseSpec()
    const patches: StackPatch[] = []

    // Template column with editType: 'number'
    const numTemplateCol: TableColumnSpec = {
      key: 'orderRef',
      label: 'Order Ref',
      template: '{{DOCO}}-{{DCTO}}',
      editType: 'number',
    }
    const { host: numColHost } = mount(() =>
      renderColumnInspector('main', 'tbl-1', numTemplateCol, makeEnv(spec, patches, 'setup')),
    )
    expect(numColHost.querySelector('#insp-col-template')).not.toBeNull()
    expect(numColHost.querySelector('#insp-col-required')).toBeNull()
    expect(numColHost.querySelector('#insp-col-min')).toBeNull()
    expect(numColHost.querySelector('#insp-col-max')).toBeNull()
    expect(numColHost.querySelector('#insp-col-maxlen')).toBeNull()

    // Template column without editType (would previously render #insp-col-maxlen)
    const textTemplateCol: TableColumnSpec = {
      key: 'orderRef',
      label: 'Order Ref',
      template: '{{DOCO}}-{{DCTO}}',
    }
    const { host: textColHost } = mount(() =>
      renderColumnInspector('main', 'tbl-1', textTemplateCol, makeEnv(spec, patches, 'setup')),
    )
    expect(textColHost.querySelector('#insp-col-template')).not.toBeNull()
    expect(textColHost.querySelector('#insp-col-required')).toBeNull()
    expect(textColHost.querySelector('#insp-col-maxlen')).toBeNull()

    // renderStackMetaInspector uses onOpenImportModal and renders no dead <input type="file">
    const onOpenImportModal = vi.fn()
    const actions: StackLifecycleActions = {
      canDelete: false,
      onDuplicate: () => {},
      onDownloadJson: () => {},
      onDelete: () => {},
      onImportJson: () => {},
      onOpenImportModal,
      onResetSamples: () => {},
    }
    const { host: metaHost } = mount(() =>
      renderStackMetaInspector(makeEnv(spec, patches, 'setup', actions)),
    )
    expect(metaHost.querySelector('input[type="file"]')).toBeNull()
    const importBtn = findButton(metaHost, 'Import .stack.json')
    expect(importBtn).toBeDefined()
    importBtn!.click()
    expect(onOpenImportModal).toHaveBeenCalledTimes(1)
  })
})
