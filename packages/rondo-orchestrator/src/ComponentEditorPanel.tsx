import { css, type Handle, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  Icon,
  requestRender,
  Select,
  SelectField,
  SwitchField,
  TextAreaField,
  TextField,
  TextInput,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  applyWirePatches,
  extractKeptAsSavedEntries,
  parseComponentDocument,
  type ConnectorDoc,
  type CustomRequestDoc,
  type FormRequestDoc,
  type NotificationDoc,
  type RuleDoc,
  type WirePatch,
} from './component-codecs.ts'
import * as P from './component-editor-primitives.tsx'
import { DataRequestEditor } from './data-request-editor.tsx'
import {
  isEditableComponentCodecDocument,
  type EditableComponentCodecDocument,
  type WorkbenchAsyncTicket,
} from './workbench-doc.ts'

export { isEditableComponentCodecDocument, type EditableComponentCodecDocument }
import { FormRecorderPanel } from './FormRecorderPanel.tsx'
import { GroovyCodeEditor } from './GroovyCodeEditor.tsx'
import { JDE_GROOVY_SNIPPETS } from './groovy-lex.ts'
import { LogicExtensionEditor, type LogicExtensionCommitOutcome } from './LogicExtensionEditor.tsx'
import type { StudioFormControlInfo, StudioFormSummary, StudioReadClient } from './studio-client.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'

export interface ComponentEditorPanelProps {
  readonly doc: EditableComponentCodecDocument
  readonly studioClient: StudioReadClient
  readonly onChange: (next: EditableComponentCodecDocument) => void
  readonly captureEditTicket: () => WorkbenchAsyncTicket
  readonly isEditTicketCurrent: (ticket: WorkbenchAsyncTicket) => boolean
  readonly commitComponentEditWithTicket: (
    next: EditableComponentCodecDocument,
    ticket: WorkbenchAsyncTicket,
  ) => LogicExtensionCommitOutcome
  readonly onPatchWire?: ((patches: readonly WirePatch[]) => void) | undefined
  readonly readOnly?: boolean | undefined
  readonly environment?: string | undefined
  readonly scriptRuntimeAvailability?: P.ScriptRuntimeAvailability | undefined
  readonly onSearchComponents?:
    | ((family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>)
    | undefined
  readonly onOpenComponent?: ((item: UdoCatalogItem) => void) | undefined
}

interface SchemaLookupState {
  busy: boolean
  error?: string | undefined
  appForms: readonly StudioFormSummary[]
  formControls: readonly StudioFormControlInfo[]
}

function renderFormSchemaPickers(
  doc: FormRequestDoc,
  schema: SchemaLookupState,
  onChange: (next: EditableComponentCodecDocument) => void,
): RemixNode {
  return (
    <>
      {schema.appForms.length > 0 ? (
        <div mix={subtleWash}>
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
        <div mix={subtleWash}>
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
  onChange: (next: EditableComponentCodecDocument) => void,
  onLookupApp: (app: string) => void,
  onLookupControls: (formName: string, version: string) => void,
): RemixNode {
  return (
    <div mix={editorStack}>
      <FormRecorderPanel doc={doc} studioClient={studioClient} onApplyCompiled={onChange} />
      <div data-editor-section="" mix={sectionBand}>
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
            label="Application"
            hint="For example, P4113"
            value={doc.application}
            onChange={(application) => onChange({ ...doc, application })}
          />
          <TextField
            id="codec-fr-form"
            label="Form"
            hint="For example, P4113_W4113A"
            value={doc.formName}
            onChange={(formName) => onChange({ ...doc, formName })}
          />
          <TextField
            id="codec-fr-version"
            label="Version"
            hint="For example, ZJDE0001"
            value={doc.version}
            onChange={(version) => onChange({ ...doc, version })}
          />
          <TextField
            id="codec-fr-return"
            label="Return controls"
            hint="Comma-separated control IDs"
            value={doc.returnControlIDs ?? ''}
            onChange={(val) => onChange({ ...doc, returnControlIDs: val || undefined })}
          />
        </div>
        <SwitchField
          id="codec-fr-bypasser"
          label="Skip form event rules"
          hint="Bypass EnterpriseOne Form Service event rules when running this request."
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
  onChange: (next: EditableComponentCodecDocument) => void,
): RemixNode {
  return (
    <div data-editor-section="" mix={sectionBand}>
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
          <div mix={fourColHeader} aria-hidden="true">
            <span>Control</span>
            <span>Action</span>
            <span>Value</span>
            <span />
          </div>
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
                <TextInput
                  ariaLabel={`Action ${idx + 1} control ID`}
                  size="xs"
                  monospace
                  value={act.controlId}
                  onChange={(controlId) => updateAct({ controlId })}
                />
                <Select
                  ariaLabel={`Action ${idx + 1} command`}
                  size="xs"
                  width="auto"
                  value={act.command}
                  options={[
                    { value: 'SetControlValue', label: 'SetControlValue' },
                    { value: 'DoAction', label: 'DoAction' },
                    { value: 'SelectRow', label: 'SelectRow' },
                    { value: 'SelectAllRows', label: 'SelectAllRows' },
                    { value: 'SetQBEValue', label: 'SetQBEValue' },
                  ]}
                  onChange={(command) => updateAct({ command })}
                />
                <TextInput
                  ariaLabel={`Action ${idx + 1} value`}
                  size="xs"
                  value={act.value ?? ''}
                  onChange={(val) => updateAct({ value: val || undefined })}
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

function defaultGroovyRuleScript(): string {
  const snippet = JDE_GROOVY_SNIPPETS.find((s) => s.id === 'groovy-rule')
  return snippet?.code ?? 'return true\n'
}

function renderRuleEditor(
  doc: RuleDoc,
  onChange: (next: EditableComponentCodecDocument) => void,
): RemixNode {
  const isGroovy = doc.customGroovy === true
  return (
    <div mix={editorStack}>
      <div data-editor-section="" mix={sectionBand}>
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
              value={doc.matchType ?? ''}
              options={[
                { value: 'matchAll', label: 'Match ALL conditions (AND)' },
                { value: 'matchAny', label: 'Match ANY condition (OR)' },
              ]}
              onChange={(v) =>
                onChange({ ...doc, matchType: v === 'matchAny' ? 'matchAny' : 'matchAll' })
              }
            />
            <div mix={listCol}>
              {doc.conditions.length > 0 ? (
                <div mix={fourColHeader} aria-hidden="true">
                  <span>Field</span>
                  <span>Condition</span>
                  <span>Value</span>
                  <span />
                </div>
              ) : null}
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
                    <TextInput
                      ariaLabel={`Condition ${idx + 1} left operand`}
                      size="xs"
                      monospace
                      value={cond.left}
                      onChange={(left) => updateCond({ left })}
                    />
                    <Select
                      ariaLabel={`Condition ${idx + 1} operator`}
                      size="xs"
                      width="auto"
                      value={cond.operator}
                      options={[
                        { value: '==', label: '==' },
                        { value: '!=', label: '!=' },
                        { value: '>=', label: '>=' },
                        { value: '<=', label: '<=' },
                        { value: '>', label: '>' },
                        { value: '<', label: '<' },
                      ]}
                      onChange={(operator) => updateCond({ operator })}
                    />
                    <TextInput
                      ariaLabel={`Condition ${idx + 1} right operand`}
                      size="xs"
                      value={cond.right}
                      onChange={(right) => updateCond({ right })}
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
  onChange: (next: EditableComponentCodecDocument) => void,
): RemixNode {
  return (
    <div data-editor-section="" mix={sectionBand}>
      <div mix={cardTitle}>Custom Request ({doc.scriptType?.toUpperCase()})</div>
      <SelectField
        id="codec-custom-type"
        label="Runtime Type"
        value={doc.scriptType ?? ''}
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
  onChange: (next: EditableComponentCodecDocument) => void,
): RemixNode {
  return (
    <div data-editor-section="" mix={sectionBand}>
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
  onChange: (next: EditableComponentCodecDocument) => void,
): RemixNode {
  return (
    <div data-editor-section="" mix={sectionBand}>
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
          label="Shortcut application"
          hint="For example, P4113"
          value={doc.shortcutApp ?? ''}
          onChange={(val) => onChange({ ...doc, shortcutApp: val || undefined })}
        />
        <TextField
          id="codec-ntf-form"
          label="Shortcut form"
          value={doc.shortcutForm ?? ''}
          onChange={(val) => onChange({ ...doc, shortcutForm: val || undefined })}
        />
      </div>
    </div>
  )
}

function editorNotices(p: ComponentEditorPanelProps, error?: string): readonly RemixNode[] {
  const { doc } = p
  const isGroovy =
    (doc.kind === 'custom_request' && doc.scriptType !== 'java') ||
    (doc.kind === 'rule' && doc.customGroovy === true)
  return [
    error ? <Banner tone="danger" headline="Schema lookup failed" guidance={error} /> : null,
    isGroovy && p.scriptRuntimeAvailability
      ? P.renderScriptRuntimeNotice('groovy', p.scriptRuntimeAvailability)
      : null,
    p.readOnly ? P.renderEditorReadOnlyBanner({ editable: false, canReserve: false }) : null,
  ]
}

/** Visual codec editor & live read-only Studio schema assistant for non-orchestration UDOs. */
export function ComponentEditorPanel(handle: Handle<ComponentEditorPanelProps>) {
  const schema: SchemaLookupState = {
    busy: false,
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
    const {
      doc,
      studioClient,
      onChange,
      captureEditTicket,
      isEditTicketCurrent,
      commitComponentEditWithTicket,
    } = handle.props
    if (doc.kind === 'data_request') {
      const emit = (patches: readonly WirePatch[]) => {
        const next = parseComponentDocument(
          doc.kind,
          applyWirePatches(doc.rawSnapshot, patches),
          doc.fallbackName ?? doc.name,
        )
        if (isEditableComponentCodecDocument(next)) {
          onChange(next)
        }
      }
      const { environment, onPatchWire = emit, readOnly = false } = handle.props
      return (
        <DataRequestEditor
          rawSnapshot={doc.rawSnapshot}
          studioClient={studioClient}
          environment={environment}
          readOnly={readOnly}
          onPatchWire={onPatchWire}
        />
      )
    }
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
      case 'message':
        body = renderNotificationEditor(doc, onChange)
        break
      case 'logic_extension':
        body = (
          <LogicExtensionEditor
            doc={doc}
            studioClient={studioClient}
            onChange={onChange}
            captureEditTicket={captureEditTicket}
            isEditTicketCurrent={isEditTicketCurrent}
            commitEdit={commitComponentEditWithTicket}
          />
        )
        break
    }

    return P.renderComponentEditorSurface({
      notices: editorNotices(handle.props, schema.error),
      work: body,
      keptEntries: extractKeptAsSavedEntries(doc.kind, doc.rawSnapshot),
    })
  }
}

const editorStack = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '10px',
  minWidth: 0,
})
const sectionBand = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '12px',
  padding: '12px 0 0',
  borderTop: `1px solid ${color.border}`,
  minWidth: 0,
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
  alignItems: 'start',
  gap: '8px',
})
const subtleWash = css({
  display: 'grid',
  gap: '8px',
  padding: '8px 12px',
  background: color.surfaceSubtle,
  minWidth: 0,
})
const chipRow = css({ display: 'flex', flexWrap: 'wrap', gap: '6px' })
const listCol = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '6px' })
const fourColHeader = css({
  display: 'none',
  '@media (min-width: 640px)': {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1.2fr) 156px minmax(0, 1fr) 76px',
    gap: '8px',
    padding: '0 8px',
    fontSize: typeScale.xs,
    fontWeight: 600,
    color: color.textSecondary,
  },
})
const actionRow = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '6px',
  padding: '6px 8px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  '@media (min-width: 640px)': {
    gridTemplateColumns: 'minmax(0, 1.2fr) 156px minmax(0, 1fr) 76px',
    alignItems: 'center',
    gap: '8px',
  },
})
const mutedText = css({ fontSize: typeScale.xs, color: color.textSecondary })
