import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  font,
  Icon,
  requestRender,
  SelectField,
  SwitchField,
  TextAreaField,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

import type {
  ComponentCodecDocument,
  ConnectorDoc,
  CustomRequestDoc,
  DataRequestDoc,
  FormRequestDoc,
  NotificationDoc,
  RuleDoc,
} from './component-codecs.ts'
import { FormRecorderPanel } from './FormRecorderPanel.tsx'
import { GroovyCodeEditor } from './GroovyCodeEditor.tsx'
import { JDE_GROOVY_SNIPPETS } from './groovy-lex.ts'
import { LogicExtensionEditor } from './LogicExtensionEditor.tsx'
import type {
  StudioFormControlInfo,
  StudioFormSummary,
  StudioReadClient,
  StudioTableColumnInfo,
} from './studio-client.ts'

export interface ComponentEditorPanelProps {
  readonly doc: ComponentCodecDocument
  readonly studioClient: StudioReadClient
  readonly onChange: (next: ComponentCodecDocument) => void
}

interface SchemaLookupState {
  busy: boolean
  error?: string | undefined
  tableColumns: readonly StudioTableColumnInfo[]
  appForms: readonly StudioFormSummary[]
  formControls: readonly StudioFormControlInfo[]
}

function renderFormSchemaPickers(
  doc: FormRequestDoc,
  schema: SchemaLookupState,
  onChange: (next: ComponentCodecDocument) => void,
): RemixNode {
  return (
    <>
      {schema.appForms.length > 0 ? (
        <div mix={schemaBox}>
          <div mix={subTitle}>Discovered Forms ({schema.appForms.length})</div>
          <div mix={chipRow}>
            {schema.appForms.map((f) => (
              <Button
                key={f.formName}
                size="sm"
                variant="ghost"
                onPress={() => onChange({ ...doc, formName: f.formName })}
              >
                {f.formName} ({f.title})
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {schema.formControls.length > 0 ? (
        <div mix={schemaBox}>
          <div mix={subTitle}>Discovered Form Controls — click to add SetControlValue</div>
          <div mix={chipRow}>
            {schema.formControls.map((ctrl) => (
              <Button
                key={ctrl.controlId}
                size="sm"
                variant="ghost"
                onPress={() =>
                  onChange({
                    ...doc,
                    actions: [
                      ...doc.actions,
                      {
                        controlId: ctrl.controlId,
                        command: ctrl.editable ? 'SetControlValue' : 'DoAction',
                        value: ctrl.editable
                          ? `\${${ctrl.label.replaceAll(/\s+/g, '')}}`
                          : undefined,
                        extra: {},
                      },
                    ],
                  })
                }
              >
                + {ctrl.controlId} {ctrl.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </>
  )
}

function renderFormRequestEditor(
  doc: FormRequestDoc,
  schema: SchemaLookupState,
  studioClient: StudioReadClient,
  onChange: (next: ComponentCodecDocument) => void,
  onLookupApp: (app: string) => void,
  onLookupControls: (formName: string, version: string) => void,
): RemixNode {
  return (
    <div mix={editorStack}>
      <FormRecorderPanel doc={doc} studioClient={studioClient} onApplyCompiled={onChange} />
      <div mix={cardBox}>
        <div mix={rowBetween}>
          <div mix={cardTitle}>Form Request Configuration</div>
          <div mix={btnRow}>
            <Button
              size="sm"
              variant="secondary"
              disabled={schema.busy || doc.application.trim() === ''}
              onPress={() => onLookupApp(doc.application)}
            >
              <Icon name="search" size={14} />
              Lookup Forms
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={schema.busy || doc.formName.trim() === ''}
              onPress={() => onLookupControls(doc.formName, doc.version)}
            >
              Lookup Controls
            </Button>
          </div>
        </div>
        <div mix={fieldGrid}>
          <TextField
            id="codec-fr-app"
            label="E1 Application (e.g. P4113)"
            value={doc.application}
            onChange={(application) => onChange({ ...doc, application })}
          />
          <TextField
            id="codec-fr-form"
            label="Form Name (e.g. P4113_W4113A)"
            value={doc.formName}
            onChange={(formName) => onChange({ ...doc, formName })}
          />
          <TextField
            id="codec-fr-version"
            label="Version"
            value={doc.version}
            onChange={(version) => onChange({ ...doc, version })}
          />
          <TextField
            id="codec-fr-return"
            label="Return Control IDs"
            value={doc.returnControlIDs ?? ''}
            onChange={(val) => onChange({ ...doc, returnControlIDs: val || undefined })}
          />
        </div>
        <SwitchField
          id="codec-fr-bypasser"
          label="Bypass Form Service Event Rules (bypassER)"
          checked={doc.bypassER === true}
          onChange={(val) => onChange({ ...doc, bypassER: val ? true : undefined })}
        />
        {renderFormSchemaPickers(doc, schema, onChange)}
      </div>

      {renderFormActionsList(doc, onChange)}
    </div>
  )
}

function renderFormActionsList(
  doc: FormRequestDoc,
  onChange: (next: ComponentCodecDocument) => void,
): RemixNode {
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={cardTitle}>Form Actions ({doc.actions.length})</div>
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            onChange({
              ...doc,
              actions: [
                ...doc.actions,
                { controlId: '1[20]', command: 'SetControlValue', value: '', extra: {} },
              ],
            })
          }
        >
          + Add Action
        </Button>
      </div>
      {doc.actions.length === 0 ? (
        <div mix={mutedText}>No form actions mapped yet. Use Lookup Controls or + Add Action.</div>
      ) : (
        <div mix={listCol}>
          {doc.actions.map((act, idx) => {
            const updateAct = (patch: Partial<FormRequestDoc['actions'][number]>) =>
              onChange({
                ...doc,
                actions: doc.actions.map((entry, i) =>
                  i === idx ? { ...entry, ...patch } : entry,
                ),
              })
            return (
              <div key={`act-${idx}`} mix={actionRow}>
                <input
                  aria-label={`Action ${idx + 1} control ID`}
                  value={act.controlId}
                  placeholder="1[20]"
                  mix={[
                    inlineInputMono,
                    on('input', (ev) => updateAct({ controlId: ev.currentTarget.value })),
                  ]}
                />
                <select
                  aria-label={`Action ${idx + 1} command`}
                  value={act.command}
                  mix={[
                    inlineSelect,
                    on('change', (ev) => updateAct({ command: ev.currentTarget.value })),
                  ]}
                >
                  <option value="SetControlValue">SetControlValue</option>
                  <option value="DoAction">DoAction</option>
                  <option value="SelectRow">SelectRow</option>
                  <option value="SelectAllRows">SelectAllRows</option>
                  <option value="SetQBEValue">SetQBEValue</option>
                </select>
                <input
                  aria-label={`Action ${idx + 1} value`}
                  value={act.value ?? ''}
                  placeholder="${Variable} or blank"
                  mix={[
                    inlineInputGrow,
                    on('input', (ev) => updateAct({ value: ev.currentTarget.value || undefined })),
                  ]}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() =>
                    onChange({ ...doc, actions: doc.actions.filter((_, i) => i !== idx) })
                  }
                >
                  Remove
                </Button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function renderDataRequestEditor(
  doc: DataRequestDoc,
  schema: SchemaLookupState,
  onChange: (next: ComponentCodecDocument) => void,
  onLookupTable: (targetName: string) => void,
): RemixNode {
  return (
    <div mix={editorStack}>
      <div mix={cardBox}>
        <div mix={rowBetween}>
          <div mix={cardTitle}>Data Request Configuration</div>
          <Button
            size="sm"
            variant="secondary"
            disabled={schema.busy || doc.targetName.trim() === ''}
            onPress={() => onLookupTable(doc.targetName)}
          >
            <Icon name="search" size={14} />
            Lookup Table/View Schema
          </Button>
        </div>
        <div mix={fieldGrid}>
          <TextField
            id="codec-dr-target"
            label="Table or Business View (e.g. F41021)"
            value={doc.targetName}
            onChange={(targetName) => onChange({ ...doc, targetName })}
          />
          <SelectField
            id="codec-dr-type"
            label="Target Type"
            value={doc.targetType}
            options={[
              { value: 'table', label: 'Table' },
              { value: 'view', label: 'Business View' },
            ]}
            onChange={(v) => onChange({ ...doc, targetType: v === 'view' ? 'view' : 'table' })}
          />
          <SelectField
            id="codec-dr-action"
            label="Query Mode"
            value={doc.actionType}
            options={[
              { value: 'select', label: 'Return Rows (Select)' },
              { value: 'aggregation', label: 'Aggregation (Sum / Count)' },
            ]}
            onChange={(v) =>
              onChange({ ...doc, actionType: v === 'aggregation' ? 'aggregation' : 'select' })
            }
          />
        </div>
        {schema.tableColumns.length > 0 ? (
          <div mix={schemaBox}>
            <div mix={subTitle}>
              {doc.targetName} Columns ({schema.tableColumns.length}) — click to add Return Field
            </div>
            <div mix={chipRow}>
              {schema.tableColumns.map((col) => (
                <Button
                  key={col.alias}
                  size="sm"
                  variant="ghost"
                  onPress={() =>
                    onChange({
                      ...doc,
                      returnFields: [
                        ...doc.returnFields,
                        { column: `${col.table}.${col.alias}`, alias: col.title, extra: {} },
                      ],
                    })
                  }
                >
                  + {col.alias} ({col.title})
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {renderDataFiltersAndReturns(doc, onChange)}
    </div>
  )
}

function renderDataFiltersAndReturns(
  doc: DataRequestDoc,
  onChange: (next: ComponentCodecDocument) => void,
): RemixNode {
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={cardTitle}>
          Filters ({doc.filters.length}) &amp; Return Fields ({doc.returnFields.length})
        </div>
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            onChange({
              ...doc,
              filters: [
                ...doc.filters,
                {
                  column: `${doc.targetName || 'F41021'}.MCU`,
                  operator: 'EQUAL',
                  value: '',
                  extra: {},
                },
              ],
            })
          }
        >
          + Add Filter
        </Button>
      </div>
      <div mix={listCol}>
        {doc.filters.map((f, idx) => {
          const updateFilter = (patch: Partial<DataRequestDoc['filters'][number]>) =>
            onChange({
              ...doc,
              filters: doc.filters.map((entry, i) => (i === idx ? { ...entry, ...patch } : entry)),
            })
          return (
            <div key={`flt-${idx}`} mix={actionRow}>
              <input
                aria-label={`Filter ${idx + 1} column`}
                value={f.column}
                mix={[
                  inlineInputMono,
                  on('input', (ev) => updateFilter({ column: ev.currentTarget.value })),
                ]}
              />
              <select
                aria-label={`Filter ${idx + 1} operator`}
                value={f.operator}
                mix={[
                  inlineSelect,
                  on('change', (ev) => updateFilter({ operator: ev.currentTarget.value })),
                ]}
              >
                <option value="EQUAL">EQUAL</option>
                <option value="NOT_EQUAL">NOT_EQUAL</option>
                <option value="GREATER">GREATER</option>
                <option value="GREATER_EQUAL">GREATER_EQUAL</option>
                <option value="LESS">LESS</option>
                <option value="LESS_EQUAL">LESS_EQUAL</option>
                <option value="CONTAINS">CONTAINS</option>
              </select>
              <input
                aria-label={`Filter ${idx + 1} value`}
                value={f.value}
                placeholder="${Input} or literal"
                mix={[
                  inlineInputGrow,
                  on('input', (ev) => updateFilter({ value: ev.currentTarget.value })),
                ]}
              />
              <Button
                size="sm"
                variant="ghost"
                onPress={() =>
                  onChange({ ...doc, filters: doc.filters.filter((_, i) => i !== idx) })
                }
              >
                Remove
              </Button>
            </div>
          )
        })}
        {doc.returnFields.map((r, idx) => {
          const updateRet = (patch: Partial<DataRequestDoc['returnFields'][number]>) =>
            onChange({
              ...doc,
              returnFields: doc.returnFields.map((entry, i) =>
                i === idx ? { ...entry, ...patch } : entry,
              ),
            })
          return (
            <div key={`ret-${idx}`} mix={actionRow}>
              <input
                aria-label={`Return field ${idx + 1} column`}
                value={r.column}
                mix={[
                  inlineInputMono,
                  on('input', (ev) => updateRet({ column: ev.currentTarget.value })),
                ]}
              />
              <input
                aria-label={`Return field ${idx + 1} alias`}
                value={r.alias ?? ''}
                placeholder="Output alias"
                mix={[
                  inlineInputGrow,
                  on('input', (ev) =>
                    updateRet({ alias: ev.currentTarget.value.trim() || undefined }),
                  ),
                ]}
              />
              <Button
                size="sm"
                variant="ghost"
                onPress={() =>
                  onChange({ ...doc, returnFields: doc.returnFields.filter((_, i) => i !== idx) })
                }
              >
                Remove
              </Button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function defaultGroovyRuleScript(): string {
  const snippet = JDE_GROOVY_SNIPPETS.find((s) => s.id === 'groovy-rule')
  return snippet?.code ?? 'return true\n'
}

function renderRuleEditor(
  doc: RuleDoc,
  onChange: (next: ComponentCodecDocument) => void,
): RemixNode {
  const isGroovy = doc.customGroovy === true
  return (
    <div mix={editorStack}>
      <div mix={cardBox}>
        <div mix={rowBetween}>
          <div mix={cardTitle}>
            {isGroovy ? 'Custom Groovy Rule' : `Rule Predicates (${doc.conditions.length})`}
          </div>
          {isGroovy ? null : (
            <Button
              size="sm"
              variant="secondary"
              onPress={() =>
                onChange({
                  ...doc,
                  conditions: [
                    ...doc.conditions,
                    { left: 'AvailableQty', operator: '>=', right: 'RequestedQty', extra: {} },
                  ],
                })
              }
            >
              + Add Condition
            </Button>
          )}
        </div>
        <SwitchField
          id="codec-rule-groovy"
          label="Use Custom Groovy Script (return boolean true/false)"
          checked={isGroovy}
          onChange={(checked) =>
            onChange({
              ...doc,
              customGroovy: checked ? true : undefined,
              groovyScript:
                checked && !(doc.groovyScript ?? '').trim()
                  ? defaultGroovyRuleScript()
                  : doc.groovyScript,
            })
          }
        />
        {isGroovy ? (
          <GroovyCodeEditor
            id="codec-rule-groovy-body"
            mode="rule"
            label="Groovy Rule Expression"
            value={doc.groovyScript ?? ''}
            onChange={(groovyScript) => onChange({ ...doc, groovyScript })}
          />
        ) : (
          <>
            <SelectField
              id="codec-rule-match"
              label="Match Mode"
              value={doc.matchType}
              options={[
                { value: 'matchAll', label: 'Match ALL conditions (AND)' },
                { value: 'matchAny', label: 'Match ANY condition (OR)' },
              ]}
              onChange={(v) =>
                onChange({ ...doc, matchType: v === 'matchAny' ? 'matchAny' : 'matchAll' })
              }
            />
            <div mix={listCol}>
              {doc.conditions.map((cond, idx) => {
                const updateCond = (patch: Partial<RuleDoc['conditions'][number]>) =>
                  onChange({
                    ...doc,
                    conditions: doc.conditions.map((entry, i) =>
                      i === idx ? { ...entry, ...patch } : entry,
                    ),
                  })
                return (
                  <div key={`cond-${idx}`} mix={actionRow}>
                    <input
                      aria-label={`Condition ${idx + 1} left operand`}
                      value={cond.left}
                      mix={[
                        inlineInputMono,
                        on('input', (ev) => updateCond({ left: ev.currentTarget.value })),
                      ]}
                    />
                    <select
                      aria-label={`Condition ${idx + 1} operator`}
                      value={cond.operator}
                      mix={[
                        inlineSelect,
                        on('change', (ev) => updateCond({ operator: ev.currentTarget.value })),
                      ]}
                    >
                      <option value="==">==</option>
                      <option value="!=">!=</option>
                      <option value=">=">&gt;=</option>
                      <option value="<=">&lt;=</option>
                      <option value=">">&gt;</option>
                      <option value="<">&lt;</option>
                    </select>
                    <input
                      aria-label={`Condition ${idx + 1} right operand`}
                      value={cond.right}
                      placeholder="Value or variable"
                      mix={[
                        inlineInputGrow,
                        on('input', (ev) => updateCond({ right: ev.currentTarget.value })),
                      ]}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() =>
                        onChange({
                          ...doc,
                          conditions: doc.conditions.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      Remove
                    </Button>
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function renderCustomEditor(
  doc: CustomRequestDoc,
  onChange: (next: ComponentCodecDocument) => void,
): RemixNode {
  return (
    <div mix={cardBox}>
      <div mix={cardTitle}>Custom Request ({doc.scriptType.toUpperCase()})</div>
      <SelectField
        id="codec-custom-type"
        label="Runtime Type"
        value={doc.scriptType}
        options={[
          { value: 'groovy', label: 'Groovy Script (AIS JVM)' },
          { value: 'java', label: 'Deployed Java Class' },
        ]}
        onChange={(v) => onChange({ ...doc, scriptType: v === 'java' ? 'java' : 'groovy' })}
      />
      {doc.scriptType === 'java' ? (
        <TextField
          id="codec-custom-class"
          label="Java Class Name"
          value={doc.className ?? ''}
          onChange={(val) => onChange({ ...doc, className: val || undefined })}
        />
      ) : (
        <GroovyCodeEditor
          id="codec-custom-groovy"
          mode="custom_request"
          label="Groovy Script Body"
          value={doc.scriptBody}
          onChange={(scriptBody) => onChange({ ...doc, scriptBody })}
        />
      )}
    </div>
  )
}

function renderConnectorEditor(
  doc: ConnectorDoc,
  onChange: (next: ComponentCodecDocument) => void,
): RemixNode {
  return (
    <div mix={cardBox}>
      <div mix={cardTitle}>Connector Configuration</div>
      <div mix={fieldGrid}>
        <TextField
          id="codec-conn-name"
          label="Connection UDO"
          value={doc.connectionName}
          onChange={(connectionName) => onChange({ ...doc, connectionName })}
        />
        <SelectField
          id="codec-conn-method"
          label="HTTP Method"
          value={doc.httpMethod}
          options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ value: m, label: m }))}
          onChange={(httpMethod) => onChange({ ...doc, httpMethod })}
        />
        <TextField
          id="codec-conn-path"
          label="Endpoint Path"
          value={doc.endpointPath}
          onChange={(endpointPath) => onChange({ ...doc, endpointPath })}
        />
      </div>
      <TextAreaField
        id="codec-conn-body"
        label="Body Template"
        rows={4}
        value={doc.bodyTemplate ?? ''}
        onChange={(val) => onChange({ ...doc, bodyTemplate: val || undefined })}
      />
    </div>
  )
}

function renderNotificationEditor(
  doc: NotificationDoc,
  onChange: (next: ComponentCodecDocument) => void,
): RemixNode {
  return (
    <div mix={cardBox}>
      <div mix={cardTitle}>Notification / Message Template</div>
      <TextField
        id="codec-ntf-subject"
        label="Subject"
        value={doc.subject}
        onChange={(subject) => onChange({ ...doc, subject })}
      />
      <TextAreaField
        id="codec-ntf-body"
        label="Body"
        rows={4}
        value={doc.body}
        onChange={(body) => onChange({ ...doc, body })}
      />
      <div mix={fieldGrid}>
        <TextField
          id="codec-ntf-app"
          label="Shortcut App (e.g. P4113)"
          value={doc.shortcutApp ?? ''}
          onChange={(val) => onChange({ ...doc, shortcutApp: val || undefined })}
        />
        <TextField
          id="codec-ntf-form"
          label="Shortcut Form"
          value={doc.shortcutForm ?? ''}
          onChange={(val) => onChange({ ...doc, shortcutForm: val || undefined })}
        />
      </div>
    </div>
  )
}

/** Visual codec editor & live read-only Studio schema assistant for non-orchestration UDOs. */
export function ComponentEditorPanel(handle: Handle<ComponentEditorPanelProps>) {
  const schema: SchemaLookupState = {
    busy: false,
    tableColumns: [],
    appForms: [],
    formControls: [],
  }
  const onRender = () => requestRender(handle)

  const runLookup = async (task: () => Promise<void>) => {
    schema.busy = true
    schema.error = undefined
    onRender()
    try {
      await task()
    } catch (caught: unknown) {
      schema.error = caught instanceof Error ? caught.message : String(caught)
    } finally {
      schema.busy = false
      onRender()
    }
  }

  return () => {
    const { doc, studioClient, onChange } = handle.props
    let body: RemixNode
    switch (doc.kind) {
      case 'form_request':
        body = renderFormRequestEditor(
          doc,
          schema,
          studioClient,
          onChange,
          (app) => {
            void runLookup(async () => {
              schema.appForms = await studioClient.getApplicationForms(app)
            })
          },
          (formName, version) => {
            void runLookup(async () => {
              schema.formControls = await studioClient.getFormSpecs(formName, version)
            })
          },
        )
        break
      case 'data_request':
        body = renderDataRequestEditor(doc, schema, onChange, (target) => {
          void runLookup(async () => {
            schema.tableColumns = await studioClient.getTableOrViewSchema(target)
          })
        })
        break
      case 'rule':
        body = renderRuleEditor(doc, onChange)
        break
      case 'custom_request':
        body = renderCustomEditor(doc, onChange)
        break
      case 'connector':
        body = renderConnectorEditor(doc, onChange)
        break
      case 'notification':
        body = renderNotificationEditor(doc, onChange)
        break
      case 'logic_extension':
        body = <LogicExtensionEditor doc={doc} studioClient={studioClient} onChange={onChange} />
        break
    }

    return (
      <div mix={editorStack}>
        {schema.error ? (
          <Banner tone="danger" headline="Schema lookup failed" guidance={schema.error} />
        ) : null}
        {body}
      </div>
    )
  }
}

const editorStack = css({ display: 'grid', gap: '10px', minWidth: 0 })
const cardBox = css({
  display: 'grid',
  gap: '10px',
  padding: '12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const cardTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const subTitle = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.textSecondary })
const rowBetween = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const btnRow = css({ display: 'flex', flexWrap: 'wrap', gap: '6px' })
const fieldGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
  gap: '8px',
})
const schemaBox = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const chipRow = css({ display: 'flex', flexWrap: 'wrap', gap: '6px' })
const listCol = css({ display: 'grid', gap: '6px' })
const actionRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  padding: '6px 8px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
})
const inlineInputMono = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  height: '28px',
  width: '132px',
  padding: '0 7px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-1px' },
})
const inlineSelect = css({
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  height: '28px',
  padding: '0 6px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-1px' },
})
const inlineInputGrow = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  height: '28px',
  flex: '1 1 130px',
  minWidth: '110px',
  padding: '0 7px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-1px' },
})
const mutedText = css({ fontSize: typeScale.xs, color: color.textSecondary })
