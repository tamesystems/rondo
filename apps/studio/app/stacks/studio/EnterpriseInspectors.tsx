import { css, type Handle, type RemixNode } from 'remix/component'

import type { FormServiceActionCode } from '@tamesystems/rondo-host'
import {
  isScaleWeightUnit,
  parseGs1Barcode,
  type ActionButtonSpec,
  type FormFieldSpec,
  type FormServiceBindingSpec,
  type GeofenceFieldSpec,
  type OrchestrationBinding,
  type RfidBatchFieldSpec,
  type ScaleWeightFieldSpec,
  type StackPatch,
  type StackSpec,
  type TagBindingSpec,
} from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  font,
  Icon,
  muted,
  requestRender,
  SelectField,
  StatusBadge,
  SwitchField,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

import { collectKnownStateKeys } from './ActionStepEditor.tsx'

const GS1_AI_PRESETS: readonly { readonly ai: string; readonly label: string }[] = [
  { ai: '01', label: '(01) GTIN / Item' },
  { ai: '10', label: '(10) Lot / Batch' },
  { ai: '17', label: '(17) Expiry Date' },
  { ai: '21', label: '(21) Serial Number' },
  { ai: '37', label: '(37) Quantity / Count' },
  { ai: '00', label: '(00) SSCC Pallet' },
]

const HOTKEY_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: '', label: 'None (tap / click only)' },
  { value: 'F1', label: 'F1 — Rugged keypad' },
  { value: 'F2', label: 'F2 — Rugged keypad' },
  { value: 'F3', label: 'F3 — Rugged keypad' },
  { value: 'F4', label: 'F4 — Rugged keypad' },
  { value: 'F5', label: 'F5 — Rugged keypad' },
  { value: 'F6', label: 'F6 — Rugged keypad' },
  { value: 'F7', label: 'F7 — Rugged keypad' },
  { value: 'F8', label: 'F8 — Rugged keypad' },
  { value: 'F9', label: 'F9 — Rugged keypad' },
  { value: 'F10', label: 'F10 — Rugged keypad' },
  { value: 'Enter', label: 'Enter — Submit / Confirm' },
  { value: 'Escape', label: 'Escape — Back / Cancel' },
]

function parseFiniteNum(raw: string, fallback: number): number {
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

function parsePositiveInt(raw: string, fallback: number, max: number): number {
  const parsed = Number.parseInt(raw, 10)
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback
}

export interface Gs1MapConfigPanelProps {
  readonly field: FormFieldSpec
  readonly spec: StackSpec
  readonly onUpdate: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void
}

function buildStateKeyOptions(
  stateKeys: readonly string[],
  currentKey: string,
): readonly { readonly value: string; readonly label: string }[] {
  const custom =
    currentKey !== '' && !stateKeys.includes(currentKey)
      ? [{ value: currentKey, label: `${currentKey} (custom)` }]
      : []
  return [
    { value: '', label: 'Choose saved field…' },
    ...stateKeys.map((k) => ({ value: k, label: k })),
    ...custom,
  ]
}

/** Visual GS1-128 composite barcode AI → stateKey mapper with live parser tester. */
export function Gs1MapConfigPanel(handle: Handle<Gs1MapConfigPanelProps>) {
  let sampleGs1 = ''
  const onRender = () => requestRender(handle)

  return () => {
    const { field, spec, onUpdate } = handle.props
    const entries = Object.entries(field.gs1Map ?? {})
    const stateKeys = collectKnownStateKeys(spec)
      .filter((entry) => !Array.isArray(spec.initialState[entry.key]))
      .map((entry) => entry.key)

    const saveEntries = (nextPairs: readonly (readonly [string, string])[]) => {
      const clean: Record<string, string> = {}
      for (const [ai, target] of nextPairs) {
        const cleanAi = ai.trim()
        if (cleanAi !== '') {
          clean[cleanAi] = target.trim()
        }
      }
      onUpdate({ gs1Map: Object.keys(clean).length > 0 ? clean : undefined })
    }

    const addAiRow = () => {
      const used = new Set(entries.map(([ai]) => ai))
      const nextPreset = GS1_AI_PRESETS.find((p) => !used.has(p.ai))
      const defaultAi = nextPreset?.ai ?? '10'
      const defaultKey = stateKeys[0] ?? field.stateKey
      saveEntries([...entries, [defaultAi, defaultKey]])
    }

    const hasSample = sampleGs1.trim() !== ''
    const parsedPreview = hasSample ? parseGs1Barcode(sampleGs1) : undefined

    return (
      <div mix={boxStyle}>
        <div mix={headerRow}>
          <span mix={boxTitle}>{`GS1-128 Composite Barcode Map (${entries.length})`}</span>
          <Button size="sm" variant="secondary" onPress={addAiRow}>
            <Icon name="plus" size={12} />
            Add GS1 AI
          </Button>
        </div>
        <p mix={[muted, metaCopy]}>
          Split one GS1-128 scan like (01)GTIN(10)LOT(17)YYMMDD into multiple JDE fields
          automatically.
        </p>
        {entries.map(([ai, stateKey], idx) => (
          <div key={`${ai}-${idx}`} mix={gs1Row}>
            <TextField
              id={`insp-gs1-ai-${field.id}-${idx}`}
              label="GS1 AI"
              value={ai}
              hint="Enter one identifier, such as 01, 10, or 17."
              onChange={(nextAi) =>
                saveEntries(entries.map((pair, i) => (i === idx ? [nextAi, pair[1]] : pair)))
              }
            />
            <SelectField
              id={`insp-gs1-key-${field.id}-${idx}`}
              label="Target field"
              value={stateKey}
              options={buildStateKeyOptions(stateKeys, stateKey)}
              onChange={(nextKey) =>
                saveEntries(entries.map((pair, i) => (i === idx ? [pair[0], nextKey] : pair)))
              }
            />
            <div mix={rowBtnAlign}>
              <Button
                size="sm"
                variant="ghost"
                ariaLabel={`Remove GS1 AI ${ai}`}
                onPress={() => saveEntries(entries.filter((_, i) => i !== idx))}
              >
                <Icon name="trash" size={12} />
              </Button>
            </div>
          </div>
        ))}
        <div mix={testerBox}>
          <TextField
            id={`insp-gs1-tester-${field.id}`}
            label="Test GS1-128 barcode"
            value={sampleGs1}
            hint="For example (01)00614141123452(10)LOT26A(17)261231."
            onChange={(val) => {
              sampleGs1 = val
              onRender()
            }}
          />
          {hasSample ? (
            <div mix={chipWrap}>
              {parsedPreview !== undefined ? (
                Object.entries(parsedPreview.ais).map(([ai, value]) => {
                  const mappedTo = field.gs1Map?.[ai]
                  return (
                    <StatusBadge
                      key={ai}
                      tone={mappedTo ? 'success' : 'neutral'}
                      icon={mappedTo ? 'check' : 'info'}
                      label={mappedTo ? `(${ai}) → ${mappedTo}: ${value}` : `(${ai}): ${value}`}
                    />
                  )
                })
              ) : (
                <StatusBadge tone="warning" icon="alert" label="Not a recognized GS1-128 barcode" />
              )}
            </div>
          ) : null}
        </div>
      </div>
    )
  }
}

/** Visual GPS & Geofence configuration controls for `kind: 'location'` fields. */
export function renderLocationFieldConfig(
  field: FormFieldSpec,
  update: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void,
): RemixNode {
  const geo = field.geofence
  const patchGeo = (next: Partial<GeofenceFieldSpec>) => {
    const base: GeofenceFieldSpec = geo ?? {
      latitude: 40.0,
      longitude: -83.0,
      radiusMeters: 250,
    }
    update({ geofence: { ...base, ...next } })
  }

  return (
    <div mix={boxStyle}>
      <span mix={boxTitle}>GPS Capture &amp; Geofence Verification</span>
      <SwitchField
        id={`insp-loc-geo-on-${field.id}`}
        label="Verify operator is inside a geofence"
        hint="Checks GPS coordinates against a plant, yard, or customer site radius."
        checked={geo !== undefined}
        onChange={(enabled) =>
          update({
            geofence: enabled ? { latitude: 40.0, longitude: -83.0, radiusMeters: 250 } : undefined,
          })
        }
      />
      {geo !== undefined ? (
        <>
          <TextField
            id={`insp-loc-geo-label-${field.id}`}
            label="Site / Yard label (optional)"
            value={geo.label ?? ''}
            hint="For example Receiving Dock A."
            onChange={(label) => patchGeo({ label: label.trim() || undefined })}
          />
          <div mix={twoUp}>
            <TextField
              id={`insp-loc-geo-lat-${field.id}`}
              type="number"
              label="Target latitude"
              value={String(geo.latitude)}
              onChange={(v) => patchGeo({ latitude: parseFiniteNum(v, geo.latitude) })}
            />
            <TextField
              id={`insp-loc-geo-lng-${field.id}`}
              type="number"
              label="Target longitude"
              value={String(geo.longitude)}
              onChange={(v) => patchGeo({ longitude: parseFiniteNum(v, geo.longitude) })}
            />
          </div>
          <TextField
            id={`insp-loc-geo-rad-${field.id}`}
            type="number"
            label="Allowed radius (meters)"
            value={String(geo.radiusMeters)}
            onChange={(v) =>
              patchGeo({ radiusMeters: parsePositiveInt(v, geo.radiusMeters, 50_000) })
            }
          />
        </>
      ) : null}
    </div>
  )
}

/** Informational panel for `kind: 'signature'` proof-of-delivery / sign-off fields. */
export function renderSignatureFieldConfig(field: FormFieldSpec): RemixNode {
  return (
    <div mix={boxStyle}>
      <span mix={boxTitle}>Signature &amp; Proof-of-Delivery Capture</span>
      <p mix={[muted, metaCopy]}>
        {`Captures operator or recipient sign-off into "${field.stateKey}" with timestamp attestation across E1 Web, Android, and iOS.`}
      </p>
    </div>
  )
}

/** Visual UHF RFID multi-EPC batch configuration controls for `kind: 'rfidBatch'` fields. */
export function renderRfidBatchFieldConfig(
  field: FormFieldSpec,
  update: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void,
): RemixNode {
  const rfid: RfidBatchFieldSpec = field.rfid ?? {}
  const patchRfid = (next: Partial<RfidBatchFieldSpec>) => update({ rfid: { ...rfid, ...next } })
  return (
    <div mix={boxStyle}>
      <span mix={boxTitle}>UHF RFID Bulk Capture (Zebra RFD40 / RFD8500)</span>
      <TextField
        id={`insp-rfid-prefix-${field.id}`}
        label="EPC Prefix Filter (optional)"
        hint="For example 3034."
        value={rfid.epcPrefix ?? ''}
        onChange={(v) => patchRfid({ epcPrefix: v.trim() || undefined })}
      />
      <div mix={twoUp}>
        <TextField
          id={`insp-rfid-max-${field.id}`}
          type="number"
          label="Max tags per batch"
          value={String(rfid.maxTags ?? 250)}
          onChange={(v) => patchRfid({ maxTags: parsePositiveInt(v, 250, 2000) })}
        />
        <TextField
          id={`insp-rfid-rssi-${field.id}`}
          type="number"
          label="Min RSSI (dBm, optional)"
          hint="For example -65."
          value={rfid.minRssiDbm !== undefined ? String(rfid.minRssiDbm) : ''}
          onChange={(v) => {
            const trimmed = v.trim()
            patchRfid({ minRssiDbm: trimmed === '' ? undefined : parseFiniteNum(trimmed, -65) })
          }}
        />
      </div>
      <SwitchField
        id={`insp-rfid-dedupe-${field.id}`}
        label="Deduplicate repeated EPC reads in burst"
        checked={rfid.deduplicate !== false}
        onChange={(checked) => patchRfid({ deduplicate: checked })}
      />
    </div>
  )
}

/** Visual Bluetooth/serial weigh scale configuration controls for `kind: 'scaleWeight'` fields. */
export function renderScaleWeightFieldConfig(
  field: FormFieldSpec,
  update: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void,
): RemixNode {
  const scale: ScaleWeightFieldSpec = field.scale ?? { expectedUnit: 'LB' }
  const patchScale = (next: Partial<ScaleWeightFieldSpec>) =>
    update({ scale: { ...scale, ...next } })
  return (
    <div mix={boxStyle}>
      <span mix={boxTitle}>Bluetooth / Serial Weigh Scale Validation</span>
      <SelectField
        id={`insp-scale-unit-${field.id}`}
        label="Expected weight unit"
        value={scale.expectedUnit}
        options={[
          { value: 'LB', label: 'LB — Pounds' },
          { value: 'KG', label: 'KG — Kilograms' },
          { value: 'G', label: 'G — Grams' },
          { value: 'OZ', label: 'OZ — Ounces' },
        ]}
        onChange={(v) => {
          if (isScaleWeightUnit(v)) {
            patchScale({ expectedUnit: v })
          }
        }}
      />
      <div mix={twoUp}>
        <TextField
          id={`insp-scale-min-${field.id}`}
          type="number"
          label="Min net weight (optional)"
          value={scale.minNetWeight !== undefined ? String(scale.minNetWeight) : ''}
          onChange={(v) =>
            patchScale({ minNetWeight: v.trim() === '' ? undefined : parseFiniteNum(v, 0) })
          }
        />
        <TextField
          id={`insp-scale-max-${field.id}`}
          type="number"
          label="Max net weight (optional)"
          value={scale.maxNetWeight !== undefined ? String(scale.maxNetWeight) : ''}
          onChange={(v) =>
            patchScale({ maxNetWeight: v.trim() === '' ? undefined : parseFiniteNum(v, 5000) })
          }
        />
      </div>
      <SwitchField
        id={`insp-scale-stable-${field.id}`}
        label="Require stable scale reading (ST)"
        checked={scale.requireStable !== false}
        onChange={(checked) => patchScale({ requireStable: checked })}
      />
      <SwitchField
        id={`insp-scale-tare-${field.id}`}
        label="Allow operator Tare zeroing"
        checked={scale.allowTare !== false}
        onChange={(checked) => patchScale({ allowTare: checked })}
      />
    </div>
  )
}

/** Visual Ignition OPC-UA / PLC Tag Declarations (`spec.tags`) editor for Stack Meta. */
export function renderIgnitionTagsEditor(
  spec: StackSpec,
  onPatch: (patch: StackPatch) => void,
): RemixNode {
  const entries = Object.entries(spec.tags ?? {})
  const addTag = () => {
    let seq = entries.length + 1
    while (spec.tags?.[`plcTag${seq}`] !== undefined) {
      seq += 1
    }
    const key = `plcTag${seq}`
    onPatch({
      op: 'setTag',
      key,
      tag: {
        label: `PLC Signal ${seq}`,
        defaultPath: `[default]Line1/Tag${seq}`,
        mode: 'read',
        dataType: 'number',
        requireGoodQuality: true,
      },
    })
  }
  return (
    <div mix={boxStyle}>
      <div mix={headerRow}>
        <span mix={boxTitle}>Ignition OPC-UA / PLC Tags (spec.tags)</span>
        <Button size="sm" variant="secondary" onPress={addTag}>
          <Icon name="plus" size={12} /> Add PLC Tag
        </Button>
      </div>
      {entries.length === 0 ? (
        <p mix={[muted, metaCopy]}>
          Declare PLC tags here to bind values via $tag, check OPC-UA quality with tagGood, or write
          handshakes via writeTag.
        </p>
      ) : (
        entries.map(([key, tag]) => (
          <div key={key} mix={subCardStyle}>
            <div mix={headerRow}>
              <StatusBadge
                tone={tag.mode === 'write' ? 'warning' : 'info'}
                icon={tag.mode === 'write' ? 'alert' : 'info'}
                label={`${key} (${tag.mode})`}
              />
              <Button size="sm" variant="ghost" onPress={() => onPatch({ op: 'removeTag', key })}>
                Remove
              </Button>
            </div>
            <TextField
              id={`insp-tag-label-${key}`}
              label="Display label"
              value={tag.label}
              onChange={(label) => onPatch({ op: 'setTag', key, tag: { ...tag, label } })}
            />
            <TextField
              id={`insp-tag-path-${key}`}
              label="Default Ignition tag path"
              hint="For example [default]Line1/Scale/NetWeight."
              value={tag.defaultPath ?? ''}
              onChange={(defaultPath) =>
                onPatch({
                  op: 'setTag',
                  key,
                  tag: { ...tag, defaultPath: defaultPath.trim() || undefined },
                })
              }
            />
            <div mix={twoUp}>
              <SelectField
                id={`insp-tag-mode-${key}`}
                label="Access mode"
                value={tag.mode}
                options={[
                  { value: 'read', label: 'Read-only ($tag)' },
                  { value: 'write', label: 'Writable (writeTag)' },
                ]}
                onChange={(mode) => {
                  if (mode === 'read' || mode === 'write') {
                    onPatch({ op: 'setTag', key, tag: { ...tag, mode } })
                  }
                }}
              />
              <SelectField
                id={`insp-tag-type-${key}`}
                label="Data type"
                value={tag.dataType ?? 'string'}
                options={[
                  { value: 'string', label: 'String' },
                  { value: 'number', label: 'Number' },
                  { value: 'boolean', label: 'Boolean' },
                ]}
                onChange={(dataType) => {
                  if (dataType === 'string' || dataType === 'number' || dataType === 'boolean') {
                    onPatch({ op: 'setTag', key, tag: { ...tag, dataType } })
                  }
                }}
              />
            </div>
            {tag.mode === 'read' ? (
              <SwitchField
                id={`insp-tag-good-${key}`}
                label="Require Good OPC-UA quality before mutations"
                checked={tag.requireGoodQuality !== false}
                onChange={(requireGoodQuality) =>
                  onPatch({
                    op: 'setTag',
                    key,
                    tag: { ...tag, requireGoodQuality } satisfies TagBindingSpec,
                  })
                }
              />
            ) : null}
          </div>
        ))
      )}
    </div>
  )
}

/** Rugged keypad hotkey picker (`F1`–`F10`, `Enter`, `Escape`) for ActionButtonSpec. */
export function renderActionHotkeyPicker(
  button: ActionButtonSpec,
  update: (patch: Partial<Omit<ActionButtonSpec, 'id'>>) => void,
): RemixNode {
  return (
    <SelectField
      id={`insp-btn-hotkey-${button.id}`}
      label="Rugged keypad hotkey (optional)"
      value={button.hotkey ?? ''}
      options={HOTKEY_OPTIONS}
      hint="Triggers this button directly from Zebra/Honeywell hardware function keys."
      onChange={(val) => update({ hotkey: val.trim() || undefined })}
    />
  )
}

const FORM_SERVICE_ACTION_OPTIONS: readonly {
  readonly value: FormServiceActionCode
  readonly label: string
}[] = [
  { value: 'R', label: 'R — Read / Browse' },
  { value: 'C', label: 'C — Create / Add' },
  { value: 'U', label: 'U — Update / Edit' },
  { value: 'D', label: 'D — Delete' },
]

function isFormActionCode(value: string): value is FormServiceActionCode {
  return value === 'R' || value === 'C' || value === 'U' || value === 'D'
}

function saveControlMapPairs(
  pairs: readonly (readonly [string, string])[],
  patchFs: (patch: Partial<FormServiceBindingSpec>) => void,
): void {
  const next: Record<string, string> = {}
  for (const [inputName, controlId] of pairs) {
    const cleanInput = inputName.trim()
    if (cleanInput !== '') {
      next[cleanInput] = controlId.trim()
    }
  }
  patchFs({ controlMap: Object.keys(next).length > 0 ? next : undefined })
}

function buildFormServiceBindingPatch(
  fs: FormServiceBindingSpec,
  patch: Partial<FormServiceBindingSpec>,
): Partial<OrchestrationBinding> {
  const next: FormServiceBindingSpec = { ...fs, ...patch }
  const name = `FORMSERVICE_${next.formName.trim().toUpperCase() || 'FORM'}`
  if (next.formServiceAction === 'R') {
    const { submitControlId: _omit, ...queryFs } = next
    return {
      mode: 'query',
      name,
      formService: { ...queryFs, formServiceAction: 'R' },
    }
  }
  return {
    mode: 'mutation',
    name,
    formService: next,
  }
}

export function submitControlError(action: FormServiceActionCode, id: string | undefined) {
  return action !== 'R' && !id?.trim()
    ? 'Enter the OK button control ID. Without it the form is never submitted.'
    : undefined
}

/** Visual inspector for EnterpriseOne Form Service bindings. */
export function renderFormServiceBindingEditor(
  binding: OrchestrationBinding,
  update: (patch: Partial<OrchestrationBinding>) => void,
  idPrefix = 'insp-fs',
): RemixNode {
  const fs = binding.formService
  if (fs === undefined) {
    return null
  }
  const controlEntries = Object.entries(fs.controlMap ?? {})
  const patchFs = (patch: Partial<FormServiceBindingSpec>) => {
    update(buildFormServiceBindingPatch(fs, patch))
  }

  return (
    <div mix={boxStyle}>
      <span mix={boxTitle}>EnterpriseOne Form Service</span>
      <TextField
        id={`${idPrefix}-formname`}
        label="E1 Form Name (App_Form)"
        value={fs.formName}
        hint="Application and form, for example P4101_W4101E."
        onChange={(v) => patchFs({ formName: v.trim().toUpperCase() })}
      />
      <TextField
        id={`${idPrefix}-version`}
        label="Version (optional)"
        value={fs.version ?? ''}
        hint="For example ZJDE0001. Leave blank for the default version."
        onChange={(v) => patchFs({ version: v.trim() || undefined })}
      />
      <SelectField
        id={`${idPrefix}-action`}
        label="Form Service action"
        value={fs.formServiceAction}
        options={FORM_SERVICE_ACTION_OPTIONS}
        onChange={(v) => {
          if (isFormActionCode(v)) {
            patchFs(
              v === 'R'
                ? { formServiceAction: v, submitControlId: undefined }
                : { formServiceAction: v, submitControlId: fs.submitControlId?.trim() || '12' },
            )
          }
        }}
      />
      {fs.formServiceAction !== 'R' ? (
        <TextField
          id={`${idPrefix}-submitctrl`}
          label="OK button control ID"
          value={fs.submitControlId ?? ''}
          hint="Control ID of the form's OK button, usually 12."
          error={submitControlError(fs.formServiceAction, fs.submitControlId)}
          onChange={(v) => patchFs({ submitControlId: v.trim() || undefined })}
        />
      ) : null}
      <TextField
        id={`${idPrefix}-retcols`}
        label="Return Control IDs"
        value={fs.returnControlIDs ?? ''}
        hint="Control IDs separated by |, for example 19|20|50."
        onChange={(v) => patchFs({ returnControlIDs: v.trim() || undefined })}
      />
      <TextField
        id={`${idPrefix}-maxrows`}
        type="number"
        label="Max grid rows"
        value={fs.maxPageSize === undefined ? '' : String(fs.maxPageSize)}
        hint="Up to 500 rows."
        onChange={(v) =>
          patchFs({
            maxPageSize: v.trim() === '' ? undefined : parsePositiveInt(v, 50, 500),
          })
        }
      />
      <div mix={headerRow}>
        <span mix={subLabel}>{`Input → Control ID Map (${controlEntries.length})`}</span>
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            saveControlMapPairs(
              [...controlEntries, [`Input_${controlEntries.length + 1}`, '18']],
              patchFs,
            )
          }
        >
          <Icon name="plus" size={12} />
          Add control mapping
        </Button>
      </div>
      {controlEntries.map(([inputName, controlId], idx) => (
        <div key={`${inputName}-${idx}`} mix={gs1Row}>
          <TextField
            id={`${idPrefix}-map-in-${idx}`}
            label="Stack input name"
            value={inputName}
            onChange={(nextIn) =>
              saveControlMapPairs(
                controlEntries.map((pair, i) => (i === idx ? [nextIn, pair[1]] : pair)),
                patchFs,
              )
            }
          />
          <TextField
            id={`${idPrefix}-map-ctrl-${idx}`}
            label="JDE Control ID"
            value={controlId}
            onChange={(nextCtrl) =>
              saveControlMapPairs(
                controlEntries.map((pair, i) => (i === idx ? [pair[0], nextCtrl] : pair)),
                patchFs,
              )
            }
          />
          <div mix={rowBtnAlign}>
            <Button
              size="sm"
              variant="ghost"
              ariaLabel={`Remove control mapping ${inputName}`}
              onPress={() =>
                saveControlMapPairs(
                  controlEntries.filter((_, i) => i !== idx),
                  patchFs,
                )
              }
            >
              <Icon name="trash" size={12} />
            </Button>
          </div>
        </div>
      ))}
    </div>
  )
}

const boxStyle = css({
  display: 'grid',
  gap: '10px',
  padding: '10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const boxTitle = css({ fontSize: typeScale.xs, fontWeight: 700, color: color.text })
const subLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.textSecondary })
const metaCopy = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.4 })
const headerRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const twoUp = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: '8px',
})
const gs1Row = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(72px, 0.9fr) minmax(0, 1.1fr) auto',
  gap: '6px',
  alignItems: 'end',
})
const rowBtnAlign = css({ paddingBottom: '2px' })
const testerBox = css({
  display: 'grid',
  gap: '6px',
  paddingTop: '6px',
  borderTop: `1px solid ${color.border}`,
})
const subCardStyle = css({
  display: 'grid',
  gap: '8px',
  padding: '8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const chipWrap = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
  fontFamily: font.mono,
})
