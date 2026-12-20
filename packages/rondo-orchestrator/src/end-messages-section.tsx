import { css, type RemixNode } from 'remix/component'
import { assert } from '@tamesystems/rondo-host'
import * as UI from '@tamesystems/rondo-ui'

import * as M from './end-inspector-model.ts'
import type * as IR from './graph-ir.ts'
import * as P from './inspector-primitives.tsx'

export interface EndMessagesSectionProps {
  readonly doc: IR.OrchestrationDocument
  readonly readOnly: boolean
  readonly filterQuery?: string | undefined
  readonly onPatchWire: (patches: readonly IR.WirePatch[]) => void
}

const BY_ID = new Map(M.END_OPTIONS.map((o) => [o.id, o]))
const reqOpt = (id: string): P.InspectorOption => {
  const opt = BY_ID.get(id)
  assert(opt !== undefined, `Missing END_OPTIONS entry: ${id}`)
  return opt
}

interface MsgBlockSpec {
  readonly id: string
  readonly option: P.InspectorOption
  readonly label: string
  readonly swKey: 'includeMessage' | 'includeWarningMessage' | 'includeErrorMessage'
  readonly textKey: 'message' | 'warningMessage' | 'errorMessage'
}

const MSG_BLOCKS: readonly MsgBlockSpec[] = [
  {
    id: 'success',
    option: reqOpt('end-msg-success'),
    label: 'Success message',
    swKey: 'includeMessage',
    textKey: 'message',
  },
  {
    id: 'warning',
    option: reqOpt('end-msg-warning'),
    label: 'Warning message',
    swKey: 'includeWarningMessage',
    textKey: 'warningMessage',
  },
  {
    id: 'error',
    option: reqOpt('end-msg-error'),
    label: 'Error message',
    swKey: 'includeErrorMessage',
    textKey: 'errorMessage',
  },
]

const RESP_SWITCHES = [
  { id: 'status', option: reqOpt('end-resp-status'), key: 'includeStatus' },
  { id: 'timestamp', option: reqOpt('end-resp-timestamp'), key: 'includeTimestamp' },
  { id: 'exec-time', option: reqOpt('end-resp-exec-time'), key: 'includeExecutionTime' },
] as const

const CUSTOM_SUMMARY = 'Custom messages'
const EVERY_LABEL = 'Include in every response'
const { color: C, font, Select: Sel, SwitchField: Sw, TextAreaField: Ta, typeScale: T } = UI

const str = (r: Readonly<Record<string, unknown>>, k: string) =>
  typeof r[k] === 'string' ? r[k] : ''

const setP = (key: string, value: unknown): IR.WirePatch => ({ op: 'set', path: [key], value })

function cue(o: P.InspectorOption, q: string, extra: readonly string[] = []): RemixNode {
  if (!q) {
    return null
  }
  const fields = [o.wirePath, ...o.keywords, ...extra, o.hint ?? '', o.label]
  const hit = fields.find((f) => P.matchesQuery(f, q))
  return hit ? <span mix={monoCss}>{P.highlightMatch(hit, q)}</span> : null
}

function insertToken(taId: string, current: string, selected: string): string {
  const token = `\${${selected}}`
  const el = typeof document === 'undefined' ? null : document.getElementById(taId)
  if (el instanceof HTMLTextAreaElement && el.value === current) {
    const { selectionStart: start, selectionEnd: end } = el
    if (start > 0 || end > 0 || document.activeElement === el) {
      return `${current.slice(0, start)}${token}${current.slice(end)}`
    }
  }
  return `${current}${token}`
}

function renderMsgBlock(
  p: EndMessagesSectionProps,
  b: MsgBlockSpec,
  groups: readonly UI.SelectOptionGroup[],
  q: string,
): RemixNode {
  const raw = p.doc.rawSnapshot
  const on = raw[b.swKey] === true
  const val = str(raw, b.textKey)
  const off = p.readOnly || !on
  const taId = `end-msg-text-${b.id}`
  const onInsert = (selected: string) => {
    if (selected !== '') {
      p.onPatchWire([setP(b.textKey, insertToken(taId, val, selected))])
    }
  }
  return (
    <div key={b.id} mix={blockCss}>
      <div mix={hdrRowCss}>
        <Sw
          id={`end-msg-sw-${b.id}`}
          label={b.option.label}
          checked={on}
          disabled={p.readOnly}
          onChange={(next) => p.onPatchWire([setP(b.swKey, next)])}
        />
        <Sel
          id={`end-msg-insert-${b.id}`}
          ariaLabel={`Insert a value into ${b.label.toLowerCase()}`}
          size="xs"
          width="auto"
          value=""
          placeholder="Insert a value"
          resetAfterChange
          groups={groups}
          disabled={off}
          onChange={onInsert}
        />
      </div>
      <Ta
        id={taId}
        label={b.label}
        rows={3}
        hint={b.option.hint}
        value={val}
        disabled={off}
        onChange={(next) => p.onPatchWire([setP(b.textKey, next)])}
      />
      {cue(b.option, q, [CUSTOM_SUMMARY, val])}
    </div>
  )
}

/** End node inspector Response messages section: 3 message blocks and 3 response telemetry switches. */
export function renderEndResponseMessagesSection(p: EndMessagesSectionProps) {
  const q = (p.filterQuery ?? '').trim()
  const active = q !== ''
  const raw = p.doc.rawSnapshot
  const groups = M.collectEndValuePickerGroups(p.doc)
  const hasCustom = MSG_BLOCKS.some((b) => str(raw, b.textKey).trim() !== '')

  const visibleBlocks = active
    ? MSG_BLOCKS.filter(
        (b) =>
          P.optionMatches(b.option, q) ||
          P.matchesQuery(CUSTOM_SUMMARY, q) ||
          P.matchesQuery(str(raw, b.textKey), q),
      )
    : MSG_BLOCKS

  const visibleResp = active
    ? RESP_SWITCHES.filter((s) => P.optionMatches(s.option, q) || P.matchesQuery(EVERY_LABEL, q))
    : RESP_SWITCHES

  const respGroup =
    visibleResp.length > 0 ? (
      <div mix={groupCss}>
        <div mix={groupLblCss}>{P.highlightMatch(EVERY_LABEL, q)}</div>
        <div mix={respRowCss}>
          {visibleResp.map((s) => (
            <div key={s.id} mix={ctrlCss}>
              <Sw
                id={`end-resp-${s.id}`}
                label={s.option.label}
                checked={raw[s.key] === true}
                disabled={p.readOnly}
                onChange={(next) => p.onPatchWire([setP(s.key, next)])}
              />
              {cue(s.option, q)}
            </div>
          ))}
        </div>
      </div>
    ) : null

  const body = (
    <div mix={colCss}>
      {visibleBlocks.map((b) => renderMsgBlock(p, b, groups, q))}
      {respGroup}
    </div>
  )
  const summary = hasCustom ? [CUSTOM_SUMMARY] : []
  const matches = active ? visibleBlocks.length + visibleResp.length : 1
  return { id: 'response-messages', title: 'Response messages', summary, matches, body } as const
}

const colCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '16px' })
const blockCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px' })
const groupCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px' })
const ctrlCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px' })
const hdrRowCss = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const respRowCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '12px' })
const groupLblCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
