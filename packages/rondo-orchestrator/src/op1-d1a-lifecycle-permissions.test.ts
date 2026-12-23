import { expect, it } from 'vite-plus/test'

import * as core from './core.ts'

const security = {
  udoType: 'ORCH',
  objectTypeEnabled: true,
  reserveAuthority: true,
  createAuthority: true,
  publishAuthority: true,
}
const input = {
  udoType: 'ORCH',
  lifecycle: 'reserved',
  isEmptyDocument: false,
  hasConflict: false,
  environmentAllowsWrite: true,
  editable: true,
  securityState: 'ready',
  security,
} as const

it('preserves inactive EnterpriseOne statuses through labels and stored draft validation', () => {
  for (const raw of ['Inactive', 'INACTIVE', 'disabled']) {
    const lifecycle = core.normalizeLifecycleState(raw)
    expect(lifecycle).toBe('inactive')
    expect(core.formatLifecycleLabel(lifecycle)).toBe('Inactive')
    const scope = {
      serverOrigin: 'https://example.org',
      environment: 'DV',
      user: 'TEST',
      componentId: 'orchestration',
      omwObjectName: 'ORCH_1',
    }
    const draft = {
      schemaVersion: 3,
      scope,
      baseFingerprint: 'abc',
      patches: [],
      savedAt: '2026-01-01',
      lifecycle,
    }
    expect(core.parseStoredPatchDraft(draft)?.lifecycle).toBe('inactive')
  }
})

const mutations = ['reserve', 'save', 'unreserve', 'saveAs', 'publish', 'editNotes'] as const

it('blocks all writes while security is unresolved, missing, mismatched or denied', () => {
  for (const [override, status, reason] of [
    [{ securityState: 'checking' }, 'checking', 'Checking your permissions in JD Edwards.'],
    [
      { securityState: 'failed' },
      'failed',
      'Could not verify your permissions. Check your connection and try again.',
    ],
    [
      { security: undefined },
      'failed',
      'Could not verify your permissions. Check your connection and try again.',
    ],
    [
      { security: { ...security, udoType: 'RULE' } },
      'failed',
      'Could not verify your permissions. Check your connection and try again.',
    ],
    [
      { security: { ...security, objectTypeEnabled: false } },
      'denied',
      'UDO security has turned off this object type for your role. Ask a security administrator to turn it on.',
    ],
  ] as const) {
    const matrix = core.evaluateLifecyclePermissionMatrix({ ...input, ...override })
    expect(matrix.status).toBe(status)
    for (const key of mutations) {
      expect(matrix.actions[key]).toMatchObject({ allowed: false, reason })
    }
  }
})

it('explains empty, conflicted, unknown, pending and inactive documents and limits inactive copies', () => {
  for (const [override, status, reason] of [
    [
      { isEmptyDocument: true, security: undefined },
      'empty',
      'Open an object to see the available actions.',
    ],
    [{ hasConflict: true }, 'conflict', 'Resolve the conflict before making changes.'],
    [
      { lifecycle: 'unknown' },
      'unknown',
      'Check the object status in JD Edwards before making changes.',
    ],
    [
      { lifecycle: 'pendingApproval' },
      'pendingApproval',
      'Wait for approval before making changes.',
    ],
    [{ lifecycle: 'inactive' }, 'inactive', 'This object is inactive. You can inspect it.'],
  ] as const) {
    const matrix = core.evaluateLifecyclePermissionMatrix({ ...input, ...override })
    expect(matrix.status).toBe(status)
    expect(matrix.canInspect).toBe(status !== 'empty')
    for (const key of mutations) {
      if (status === 'inactive' && key === 'saveAs') {
        expect(matrix.actions[key].allowed).toBe(true)
      } else {
        expect(matrix.actions[key]).toMatchObject({ allowed: false, reason })
      }
    }
  }
  for (const override of [
    { editable: false },
    { environmentAllowsWrite: false },
    { security: { ...security, createAuthority: false } },
  ]) {
    expect(
      core.evaluateLifecyclePermissionMatrix({ ...input, ...override, lifecycle: 'inactive' })
        .actions.saveAs.allowed,
    ).toBe(false)
  }
})

it('offers reserve for shared objects and save for editable objects under each separate authority', () => {
  const authorities = [false, true].flatMap((createAuthority) =>
    [false, true].flatMap((reserveAuthority) =>
      [false, true].map((publishAuthority) => ({
        ...security,
        createAuthority,
        reserveAuthority,
        publishAuthority,
      })),
    ),
  )
  const editableActions = ['save', 'saveAs', 'publish', 'editNotes']
  for (const [lifecycle, primary, available] of [
    ['shared', 'reserve', ['reserve', 'saveAs']],
    ['reserved', 'save', [...editableActions, 'unreserve']],
    ['personal', 'save', editableActions],
    ['draft', 'save', editableActions],
    ['rework', 'save', editableActions],
  ] as const) {
    for (const grants of authorities) {
      const required = {
        save: grants.createAuthority,
        saveAs: grants.createAuthority,
        editNotes: grants.createAuthority,
        reserve: grants.reserveAuthority,
        unreserve: grants.reserveAuthority,
        publish: grants.publishAuthority,
      }
      for (const [editable, environmentAllowsWrite] of [
        [false, true],
        [true, false],
        [true, true],
      ] as const) {
        const matrix = core.evaluateLifecyclePermissionMatrix({
          ...input,
          lifecycle,
          editable,
          environmentAllowsWrite,
          security: grants,
        })
        expect(matrix.status).toBe(lifecycle)
        for (const key of mutations) {
          const action = matrix.actions[key]
          const expected =
            editable &&
            environmentAllowsWrite &&
            available.some((item) => item === key) &&
            required[key]
          expect(action.allowed).toBe(expected)
          expect(action.primary).toBe(key === primary)
          if (!action.allowed) {
            expect(action.reason).toMatch(/\w+ \w+/)
          }
        }
      }
    }
  }
})

it('distinguishes lifecycle restrictions from read-only settings and missing role permissions', () => {
  const reasons = (override: Partial<core.LifecyclePermissionInput>) =>
    core.evaluateLifecyclePermissionMatrix({ ...input, ...override }).actions
  expect(reasons({ editable: false }).save.reason).toBe('This editor cannot change this object.')
  expect(reasons({ environmentAllowsWrite: false }).save.reason).toBe(
    'This environment is read-only.',
  )
  expect(reasons({}).reserve.reason).toBe('This object is already reserved.')
  expect(reasons({ lifecycle: 'shared' }).save.reason).toBe(
    'Reserve the shared object before making changes.',
  )
  const personal = reasons({ lifecycle: 'personal' })
  expect(personal.reserve.reason).toBe('Only shared objects can be reserved.')
  expect(personal.unreserve.reason).toBe('This object is not reserved.')
  const denied = reasons({
    security: {
      ...security,
      createAuthority: false,
      reserveAuthority: false,
      publishAuthority: false,
    },
  })
  expect(denied.save.reason).toBe(
    'Your role lacks UDO create authority for this object type. Ask a security administrator to grant it.',
  )
  expect(denied.unreserve.reason).toBe(
    'Your role lacks UDO reserve authority for this object type. Ask a security administrator to grant it.',
  )
  expect(denied.publish.reason).toBe(
    'Your role lacks UDO publish authority for this object type. Ask a security administrator to grant it.',
  )
  expect(denied.editNotes.reason).toBe(
    'Changing notes needs UDO create authority for this object type. Ask a security administrator to grant it.',
  )
})

const notes = [5, 1, 3].map((noteSequence) => ({
  noteSequence,
  noteId: String(noteSequence),
  text: 'Note ' + noteSequence,
  author: 'TEST',
  updatedAt: '2026-01-01',
}))
const project = {
  tokenProjectName: ' PRJ_01 ',
  name: 'Example',
  description: 'Example service',
  productCode: '55',
}

it('targets the chosen note for edits and deletes and allocates max plus one for new project notes', () => {
  expect(core.selectNoteForEdit(notes, 3)).toEqual(notes[2])
  expect(core.nextNoteSequence([])).toBe(1)
  expect(core.nextNoteSequence(notes)).toBe(6)
  expect(() => core.nextNoteSequence([{ ...notes[0]!, noteSequence: undefined }])).toThrow(
    'Could not determine the next note number. Reload the notes and try again.',
  )
  for (const mutation of [
    { kind: 'edit', noteSequence: 3 },
    { kind: 'delete', noteSequence: 1 },
    { kind: 'create' },
  ] as const) {
    expect(core.buildNoteMutationContext(notes, { ...project, ...mutation })).toEqual({
      ...project,
      tokenProjectName: 'PRJ_01',
      noteSequence: mutation.kind === 'create' ? 6 : mutation.noteSequence,
    })
  }
})

it('rejects stale or ambiguous note targets without switching to a different note', () => {
  for (const list of [notes, [...notes, ...notes]]) {
    const noteSequence = list === notes ? 4 : 3
    expect(core.selectNoteForEdit(list, noteSequence)).toBeUndefined()
    expect(() =>
      core.buildNoteMutationContext(list, { ...project, kind: 'delete', noteSequence }),
    ).toThrow('Reload the notes and select the note again.')
  }
})

it('keeps 175 OMW IDs searchable and distinct across 167 names and eight collisions', () => {
  const items = Array.from({ length: 175 }, (_, i) => ({
    omwObjectName: 'OMW_' + i,
    name: 'Service ' + (i % 167),
    description: 'Description ' + i,
  }))
  const options = core.buildAuthoringPickerOptions(core.filterAuthoringPickerItems(items, ' '))
  expect(options).toEqual(
    items.map(({ omwObjectName, name }) => ({
      value: omwObjectName,
      label: name,
      detail: omwObjectName,
    })),
  )
  expect(core.filterAuthoringPickerItems(items, ' SERVICE 0 ')).toEqual([items[0], items[167]])
  expect(core.filterAuthoringPickerItems(items, 'omw_174')).toEqual([items[174]])
  const index = core.buildComponentDescriptionIndex(items)
  for (const item of items) {
    expect(index[item.omwObjectName]).toBe(item.description)
  }
  expect(index['Service 0']).toBeUndefined()
})

it('keeps description keys safe when display names overlap object IDs and prototype keys', () => {
  const index = core.buildComponentDescriptionIndex([
    { omwObjectName: 'A', name: 'Shared', description: '  First  ' },
    { omwObjectName: 'B', name: 'A', description: 'Second' },
    { omwObjectName: '__proto__', name: 'Shared', description: 'Third' },
  ])
  expect(index['A']).toBe('First')
  expect(index['__proto__']).toBe('Third')
  expect(index['constructor']).toBeUndefined()
})

it('unifies Studio environment write authority via resolveStudioWriteAuthority and preserves env-compare confirmation provenance', async () => {
  expect(
    core.resolveStudioWriteAuthority({
      environment: 'JDV920',
      readEnvironment: 'JDV920',
      writeClient: { environment: 'JDV920', canWriteInEnvironment: true },
    }),
  ).toEqual({ allowed: true, environment: 'JDV920' })

  for (const blocked of [
    { environment: '' },
    { environment: 'JPD920' },
    { environment: 'JPY920' },
    { environment: 'JDV920', canWriteInEnvironment: false },
    {
      environment: 'JDV920',
      readEnvironment: 'JPD920',
      writeClient: { environment: 'JDV920', canWriteInEnvironment: true },
    },
    {
      environment: 'JDV920',
      writeClient: { environment: 'JPD920', canWriteInEnvironment: true },
    },
    { environment: 'JDV920', targetEnvironment: 'JPD920' },
  ]) {
    expect(core.resolveStudioWriteAuthority(blocked).allowed).toBe(false)
  }

  // Env-compare: pre-issued token keeps requested vs confirmed environment distinct
  const tokenConn = await core.connectLiveTargetEnvClient({
    endpoint: 'https://target.example.test',
    environment: 'JPY920',
    username: 'JDE',
    token: 'PRE_ISSUED_TOK',
    fetch: async () => new Response(JSON.stringify({}), { status: 200 }),
  })
  expect(tokenConn.requestedEnvironment).toBe('JPY920')
  expect(tokenConn.confirmedEnvironment).toBeUndefined()
  expect(tokenConn.environmentConfirmed).toBe(false)

  // Env-compare: AIS login records server-confirmed environment distinctly from requested
  const loginConn = await core.connectLiveTargetEnvClient({
    endpoint: 'https://target.example.test',
    environment: 'JPY920',
    username: 'JDE',
    password: 'secret',
    fetch: async () =>
      new Response(
        JSON.stringify({
          username: 'JDE',
          environment: 'JPY920',
          role: '*ALL',
          userInfo: { token: 'AIS_TOK', alphaName: 'JDE' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  })
  expect(loginConn.requestedEnvironment).toBe('JPY920')
  expect(loginConn.confirmedEnvironment).toBe('JPY920')
  expect(loginConn.environmentConfirmed).toBe(true)

  // Env-compare: AIS login fails closed when server returns a different environment
  await expect(
    core.connectLiveTargetEnvClient({
      endpoint: 'https://target.example.test',
      environment: 'JPY920',
      username: 'JDE',
      password: 'secret',
      fetch: async () =>
        new Response(
          JSON.stringify({
            username: 'JDE',
            environment: 'JPD920',
            role: '*ALL',
            userInfo: { token: 'AIS_TOK', alphaName: 'JDE' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    }),
  ).rejects.toThrow(/did not confirm the requested environment JPY920/i)
})
