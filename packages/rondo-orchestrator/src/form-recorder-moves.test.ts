import { describe, expect, it } from 'vite-plus/test'

import {
  buildRecorderActionDragCandidates,
  compileRecordedSessionToFormRequest,
  parseComponentDocument,
  recordFormInteraction,
  serializeComponentDocument,
  startFormRecorderSession,
  toggleRecordedActionParameterized,
  type FormRequestDoc,
  type FormRecorderSession,
} from './core.ts'

function baseFormDoc(): FormRequestDoc {
  const raw = {
    name: 'SREQ_RecorderMoves',
    shortDesc: 'Recorder move preservation',
    vendorMeta: { keep: true },
    serviceRequestSteps: [
      {
        type: 'formRequest',
        appOID: 'P4113_W4113A',
        formMode: 'A',
        formActions: [],
      },
    ],
  }
  const parsed = parseComponentDocument('form_request', raw, 'SREQ_RecorderMoves')
  if (parsed.kind !== 'form_request') {
    throw new Error('Expected a form request document')
  }
  return parsed
}

function recordedSession(): FormRecorderSession {
  let session = startFormRecorderSession({
    application: 'P4113',
    formName: 'P4113_W4113A',
    version: 'ZJDE0001',
  })
  session = recordFormInteraction(session, {
    command: 'SetControlValue',
    controlId: '1[20]',
    label: 'Item Number',
    rawValue: '220',
  })
  session = recordFormInteraction(session, {
    command: 'SetControlValue',
    controlId: '1[30]',
    label: 'Quantity',
    rawValue: '10',
  })
  session = recordFormInteraction(session, {
    command: 'SelectRow',
    controlId: '1',
    label: 'Grid Row',
    gridRowIndex: 1,
  })
  session = recordFormInteraction(session, {
    command: 'DoAction',
    controlId: '12',
    label: 'OK',
  })
  const first = session.actions[0]
  if (first) {
    session = toggleRecordedActionParameterized(session, first.id)
  }
  return session
}

describe('M10 E3 form recorder action moves keep every field', () => {
  it('preserves full compiled action content across every drag candidate', () => {
    const baseDoc = baseFormDoc()
    const session = recordedSession()
    const before = compileRecordedSessionToFormRequest(baseDoc, session)
    const beforeWire = serializeComponentDocument(before)
    const originalActions = [...before.actions]

    for (const candidate of buildRecorderActionDragCandidates(session, session.actions[0]!.id)) {
      const after = compileRecordedSessionToFormRequest(baseDoc, candidate.state)
      // The expected action order follows the candidate's recorded action order directly.
      const expectedOrder = candidate.state.actions.map((recorded) => {
        const index = session.actions.findIndex((item) => item.id === recorded.id)
        if (index < 0) {
          throw new Error('Expected reordered action to come from the session')
        }
        return originalActions[index]!
      })
      const expectedDoc: FormRequestDoc = { ...before, actions: expectedOrder }
      const expectedWire = serializeComponentDocument(expectedDoc)
      expect(serializeComponentDocument(after)).toEqual(expectedWire)

      const actualActions = after.actions
      expect(actualActions).toEqual(expectedOrder)
      // Every stored recorder-action field and untouched sibling stays verbatim in the session.
      expect(candidate.state.actions).toEqual(
        candidate.state.actions.map((recorded) => {
          const original = session.actions.find((item) => item.id === recorded.id)
          expect(original).toBeDefined()
          return original
        }),
      )
      const beforeActionsMultiset = originalActions.map((action) => JSON.stringify(action)).sort()
      const afterActionsMultiset = actualActions.map((action) => JSON.stringify(action)).sort()
      expect(afterActionsMultiset).toEqual(beforeActionsMultiset)
    }
    expect(serializeComponentDocument(before)).toEqual(beforeWire)
  })
})
