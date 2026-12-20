import { css, on, type Handle, type RemixNode } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'

import * as IR from './graph-ir.ts'
import { disclosure } from './inspector-primitives.tsx'
import * as M from './start-inspector-model.ts'

type In = IR.OrchestrationInputSpec
type KnownType = Exclude<IR.OrchestrationDataType, 'Unknown'>
type Child = M.ArrayChildField

export interface StartInputRowEditorProps {
  readonly doc: IR.OrchestrationDocument
  readonly input: In
  readonly index: number
  readonly readOnly: boolean
  readonly onUpdate: (next: In) => void
}

const { Button: Btn, Icon, SelectField: Sel, SwitchField: Sw, TextField: Tf, Tooltip } = UI
const { color: C, plural, typeScale: T } = UI
const UNKNOWN_HINT = "Type kept as saved in Oracle's Studio"
const BLANK_LBL = 'Use blank as the default'
const LABELS = new Map<string, string>(IR.ORCHESTRATION_INPUT_TYPES.map((o) => [o.value, o.label]))
const TYPE_OPTS = IR.ORCHESTRATION_INPUT_TYPES.map((o) => ({
  value: o.value,
  label: o.label === o.value ? o.label : `${o.label} (${o.value})`,
}))

const asKnown = (v: string) => IR.ORCHESTRATION_INPUT_TYPES.find((o) => o.value === v)?.value
const optStr = (v: string) => (v === '' ? undefined : v)
const withExtra = (extra: Readonly<Record<string, unknown>>, key: string, value: unknown) => {
  const { [key]: _removed, ...rest } = extra
  return value === undefined ? rest : { ...rest, [key]: value }
}
const tf = (
  id: string,
  lbl: string,
  val: string,
  ro: boolean,
  fn: (v: string) => void,
  e?: string,
) => <Tf id={id} label={lbl} value={val} error={e} disabled={ro} onChange={fn} />
const sw = (id: string, lbl: string, val: boolean, ro: boolean, fn: (v: boolean) => void) => (
  <Sw id={id} label={lbl} checked={val} disabled={ro} onChange={fn} />
)

/** Secondary metadata text for a Start input summary row. */
export function inputSummaryMeta(doc: IR.OrchestrationDocument, index: number): string {
  const input = doc.inputs[index]
  if (!input) {
    return ''
  }
  const raw = M.rawInputWireType(doc, index)
  let base = LABELS.get(input.type) ?? raw
  if (input.type === 'Array') {
    const n = M.readArrayChildFields(input).length
    base = n > 0 ? `array of ${plural(n, 'field')}` : 'Array'
  } else if (!M.isKnownInputWireType(raw) && raw !== '') {
    base = raw
  }
  return input.required === true ? `${base} · Required` : base
}

function typeSel(
  id: string,
  val: IR.OrchestrationDataType,
  raw: string,
  known: boolean,
  ro: boolean,
  onSet: (t: KnownType) => void,
): RemixNode {
  if (!known) {
    const saved = raw || val
    const opts = [{ value: saved, label: saved }]
    return <Sel id={id} label="Type" value={saved} options={opts} disabled hint={UNKNOWN_HINT} />
  }
  const onChange = (v: string) => {
    const next = asKnown(v)
    if (next) {
      onSet(next)
    }
  }
  return (
    <Sel id={id} label="Type" value={val} options={TYPE_OPTS} disabled={ro} onChange={onChange} />
  )
}

function arrayBlock(
  input: In,
  idx: number,
  ro: boolean,
  closed: ReadonlySet<number>,
  onToggle: (ci: number) => void,
  onUpdate: (next: In) => void,
): RemixNode {
  const list = M.readArrayChildFields(input)
  const save = (next: readonly Child[]) => onUpdate(M.writeArrayChildFields(input, next))
  const patch = (ci: number, p: Partial<Child>) =>
    save(list.map((c, i) => (i === ci ? { ...c, ...p } : c)))
  const add = () =>
    save([...list, { name: M.nextUnusedInputName(list), type: 'String', required: false }])
  const addLbl = `Add field to ${input.name || 'array'}`
  return (
    <div data-array-children="" mix={arrayWrap}>
      {list.map((c, ci) => {
        const id = `si-${idx}-c-${ci}`
        const bodyId = `${id}-body`
        const off = closed.has(ci)
        const tLbl = LABELS.get(c.type) ?? c.type
        const meta = c.required === true ? `${tLbl} · Required` : tLbl
        const p = (x: Partial<Child>) => patch(ci, x)
        const rm = () => save(list.filter((_, i) => i !== ci))
        return (
          <div key={id} mix={childWrap}>
            <div mix={childHead}>
              <button
                type="button"
                aria-expanded={!off}
                aria-controls={bodyId}
                mix={[disclosure, childBtn, on('click', () => onToggle(ci))]}
              >
                <Icon name={off ? 'chevronRight' : 'chevronDown'} size={12} />
                <span mix={childName}>{c.name || 'Unnamed field'}</span>
                <span mix={childMeta}>{meta}</span>
              </button>
              {ro ? null : (
                <Tooltip label="Remove field" align="end">
                  <Btn variant="ghost" size="sm" ariaLabel="Remove field" onPress={rm}>
                    <Icon name="trash" size={14} />
                  </Btn>
                </Tooltip>
              )}
            </div>
            {off ? null : (
              <div id={bodyId} mix={childGrid}>
                {tf(`${id}-n`, 'Name', c.name, ro, (name) => p({ name }))}
                {tf(`${id}-d`, 'Display name', c.displayName ?? '', ro, (s) =>
                  p({ displayName: optStr(s) }),
                )}
                {typeSel(`${id}-t`, c.type, c.type, c.type !== 'Unknown', ro, (type) =>
                  p({ type }),
                )}
                {sw(`${id}-r`, 'Required', c.required === true, ro, (required) => p({ required }))}
                {sw(`${id}-b`, BLANK_LBL, c.useBlankDefault === true, ro, (v) =>
                  p({ useBlankDefault: v }),
                )}
              </div>
            )}
          </div>
        )
      })}
      {ro ? null : (
        <div>
          <Btn variant="ghost" size="sm" onPress={add}>
            {addLbl}
          </Btn>
        </div>
      )}
    </div>
  )
}

/** Full Start Inputs row editor with duplicate-name guard, unknown-type preservation, and nested array[] fields. */
export function StartInputRowEditor(handle: Handle<StartInputRowEditorProps>) {
  let draftName: string | undefined
  let syncedKey = ''
  let closed = new Set<number>()

  return () => {
    const { doc, input, index: k, readOnly: ro, onUpdate } = handle.props
    const rowKey = `${k}:${input.name}`
    if (rowKey !== syncedKey) {
      syncedKey = rowKey
      draftName = undefined
      closed = new Set()
    }
    const shown = draftName ?? input.name
    const dup = M.isDuplicateInputName(doc.inputs, shown, k)
    const err = dup ? `Another input is already named ${shown.trim()}` : undefined
    const raw = M.rawInputWireType(doc, k)
    const disp = typeof input.extra['displayName'] === 'string' ? input.extra['displayName'] : ''
    const onName = (value: string) => {
      if (M.isDuplicateInputName(doc.inputs, value, k)) {
        draftName = value
        void handle.update()
        return
      }
      draftName = undefined
      syncedKey = `${k}:${value}`
      onUpdate({ ...input, name: value })
      void handle.update()
    }
    const onToggle = (ci: number) => {
      const next = new Set(closed)
      if (next.has(ci)) {
        next.delete(ci)
      } else {
        next.add(ci)
      }
      closed = next
      void handle.update()
    }
    const setEx = (key: string, val: unknown) =>
      onUpdate({ ...input, extra: withExtra(input.extra, key, val) })
    const onDisp = (v: string) => setEx('displayName', optStr(v))
    const onType = (type: KnownType) => onUpdate({ ...input, type })
    const onReq = (required: boolean) => onUpdate({ ...input, required })
    const onDef = (v: string) => onUpdate({ ...input, defaultValue: optStr(v) })
    const onBlank = (v: boolean) => setEx('useBlankDefault', v)
    const blankOn = input.extra['useBlankDefault'] === true
    return (
      <>
        {tf(`sn-${k}`, 'Name', shown, ro, onName, err)}
        {tf(`sd-${k}`, 'Display name', disp, ro, onDisp)}
        {typeSel(`st-${k}`, input.type, raw, M.isKnownInputWireType(raw), ro, onType)}
        {sw(`sr-${k}`, 'Required', input.required === true, ro, onReq)}
        {input.type === 'Array' ? (
          arrayBlock(input, k, ro, closed, onToggle, onUpdate)
        ) : (
          <>
            {tf(`sv-${k}`, 'Default value', input.defaultValue ?? '', ro, onDef)}
            {sw(`sb-${k}`, BLANK_LBL, blankOn, ro, onBlank)}
          </>
        )}
      </>
    )
  }
}

const col = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '8px',
  minWidth: 0,
} as const
const arrayWrap = css({ ...col, gridColumn: '1 / -1', paddingInlineStart: '16px' })
const childWrap = css({ ...col, borderTop: `1px solid ${C.border}`, paddingTop: '8px' })
const childHead = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'center',
  gap: '4px',
  minWidth: 0,
})
const childBtn = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '0 4px',
  minWidth: 0,
})
const childName = css({
  fontSize: T.sm,
  color: C.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
})
const childMeta = css({ fontSize: T.xs, color: C.textSecondary })
const childGrid = css({
  ...col,
  '@container (min-width: 600px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
})
