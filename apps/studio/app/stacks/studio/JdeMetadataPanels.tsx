import { css, on, type Handle, type RemixNode } from 'remix/component'

import { assertNever, type EnterpriseOne, type UdcOption } from '@tamesystems/rondo-host'
import {
  buildDirectF0005UdcBinding,
  createStudioJdeMetadataFacade,
  JDE_DATA_DICTIONARY,
  type FormFieldSpec,
  type JdeDataDictionaryEntry,
  type JdeObjectCatalogEntry,
  type MetadataLookupResult,
  type OrchestrationBinding,
  type StudioJdeMetadataFacade,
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
  TextField,
  type IconName,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

// On-demand Studio JDE metadata UI panels wired to `StudioJdeMetadataFacade`.
// Surfaces explicit Live / Empty / Denied (View Security) / Offline status badges so BAs
// never confuse JDE security denial or offline fallback with an empty table.

interface StatusBadgeDescriptor {
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
}

function badgeForMetadataResult<TOk, TEmpty>(
  result: MetadataLookupResult<TOk, TEmpty>,
  liveSourceLabel: string,
): StatusBadgeDescriptor {
  switch (result.status) {
    case 'ok':
      return {
        tone: 'success',
        icon: 'checkCircle',
        label: result.cached ? `${liveSourceLabel} · Cached` : `${liveSourceLabel} · Live`,
      }
    case 'empty':
      return { tone: 'neutral', icon: 'info', label: `${liveSourceLabel} · Empty` }
    case 'denied':
      return {
        tone: 'warning',
        icon: 'lock',
        label:
          result.code === 'SESSION_EXPIRED' ? 'Session expired (444)' : 'Denied (View Security)',
      }
    case 'offline':
      return { tone: 'neutral', icon: 'minusCircle', label: 'Offline · Built-in fallback' }
    default:
      return assertNever(result)
  }
}

function toFieldPatchFromDd(entry: JdeDataDictionaryEntry): Partial<Omit<FormFieldSpec, 'id'>> {
  return {
    ddAlias: entry.alias,
    label: entry.label,
    kind: entry.fieldKind,
    maxLength: entry.maxLength,
    decimals: entry.decimals,
    metadataSource: 'jde',
    ...(entry.sampleValue !== '' ? { placeholder: `e.g. ${entry.sampleValue}` } : {}),
    ...(entry.udc ? { udc: { sy: entry.udc.productCode, rt: entry.udc.userDefinedCodes } } : {}),
  }
}

function fieldProvenanceLabel(field: FormFieldSpec): string {
  if (field.metadataSource === 'jde' && field.ddAlias) {
    return `JDE DD · ${field.ddAlias}`
  }
  return field.ddAlias ? `DD · ${field.ddAlias} (inferred)` : 'Manual / inferred'
}

export interface FieldMetadataLookupBoxProps {
  readonly field: FormFieldSpec
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly metadataFacade?: StudioJdeMetadataFacade | undefined
  readonly onUpdateField: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void
  readonly onWireUdcBinding: (key: string, binding: OrchestrationBinding) => void
}

function resolveDdEntryForApply(
  res: MetadataLookupResult<JdeDataDictionaryEntry, undefined>,
): JdeDataDictionaryEntry | undefined {
  if (res.status === 'ok') {
    return res.data
  }
  if (res.status === 'denied' || res.status === 'offline') {
    return res.fallback
  }
  return undefined
}

function renderDdResultSection(
  ddResult: MetadataLookupResult<JdeDataDictionaryEntry, undefined> | undefined,
  onApply: (entry: JdeDataDictionaryEntry) => void,
): RemixNode {
  if (ddResult === undefined) {
    return null
  }
  const badge = badgeForMetadataResult(ddResult, 'F9210')
  const applyEntry = resolveDdEntryForApply(ddResult)
  const detailText =
    ddResult.status === 'ok'
      ? `${ddResult.data.alias} · ${ddResult.data.label} (${ddResult.data.fieldKind}, max ${ddResult.data.maxLength}${ddResult.data.udc ? `, UDC ${ddResult.data.udc.productCode}/${ddResult.data.udc.userDefinedCodes}` : ''})`
      : ddResult.message
  return (
    <div mix={resultCard} data-dd-lookup-status={ddResult.status}>
      <div mix={headerRow}>
        <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
        {applyEntry ? (
          <Button size="sm" variant="secondary" onPress={() => onApply(applyEntry)}>
            {`Apply ${applyEntry.alias}`}
          </Button>
        ) : null}
      </div>
      <span mix={[muted, detailLine]}>{detailText}</span>
    </div>
  )
}

function renderUdcResultSection(
  udcResult: MetadataLookupResult<readonly UdcOption[]> | undefined,
): RemixNode {
  if (udcResult === undefined) {
    return null
  }
  const badge = badgeForMetadataResult(udcResult, 'F0005')
  const items = udcResult.status === 'ok' ? udcResult.data : []
  return (
    <div mix={resultCard} data-udc-lookup-status={udcResult.status}>
      <div mix={headerRow}>
        <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
        {udcResult.status === 'ok' ? (
          <span
            mix={[muted, detailLine]}
          >{`${items.length} ${items.length === 1 ? 'code' : 'codes'}`}</span>
        ) : null}
      </div>
      {udcResult.status === 'ok' ? (
        <div mix={udcPreviewList}>
          {items.slice(0, 6).map((item) => (
            <div key={item.code} mix={udcPreviewRow}>
              <code mix={codeChip}>{item.code === ' ' ? '(blank)' : item.code}</code>
              <span mix={udcDesc}>{item.description}</span>
            </div>
          ))}
          {items.length > 6 ? (
            <span mix={[muted, detailLine]}>{`+${items.length - 6} more UDC codes`}</span>
          ) : null}
        </div>
      ) : (
        <span mix={[muted, detailLine]}>{udcResult.message}</span>
      )}
    </div>
  )
}

/** Field Inspector Data Dictionary + live F9210 / F0005 UDC lookup panel. */
export function FieldMetadataLookupBox(handle: Handle<FieldMetadataLookupBoxProps>) {
  let aliasInput = handle.props.field.ddAlias ?? ''
  let lastFieldId = handle.props.field.id
  let ddLoading = false
  let ddResult: MetadataLookupResult<JdeDataDictionaryEntry, undefined> | undefined
  let udcLoading = false
  let udcResult: MetadataLookupResult<readonly UdcOption[]> | undefined
  let udcLookupKey = ''
  let ddSeq = 0
  let udcSeq = 0

  function getFacade(): StudioJdeMetadataFacade {
    return (
      handle.props.metadataFacade ??
      createStudioJdeMetadataFacade({ enterpriseOne: handle.props.enterpriseOne })
    )
  }

  async function lookupDd(forceRefresh = false): Promise<void> {
    const query = aliasInput.trim()
    if (query === '') {
      return
    }
    const seq = ++ddSeq
    ddLoading = true
    requestRender(handle)
    const res = await getFacade().lookupDataDictionaryAlias(query, { forceRefresh })
    if (seq !== ddSeq) {
      return
    }
    ddLoading = false
    ddResult = res
    requestRender(handle)
  }

  async function previewUdc(sy: string, rt: string, forceRefresh = false): Promise<void> {
    const seq = ++udcSeq
    udcLoading = true
    udcLookupKey = `${sy}/${rt}`
    requestRender(handle)
    const res = await getFacade().lookupUdcValues(sy, rt, { forceRefresh })
    if (seq !== udcSeq) {
      return
    }
    udcLoading = false
    udcResult = res
    requestRender(handle)
  }

  return () => {
    const { field, onUpdateField, onWireUdcBinding } = handle.props
    if (field.id !== lastFieldId) {
      lastFieldId = field.id
      aliasInput = field.ddAlias ?? ''
      ddResult = undefined
      udcResult = undefined
      udcLookupKey = ''
    }
    const currentUdcKey = field.udc ? `${field.udc.sy}/${field.udc.rt}` : ''
    if (udcLookupKey !== '' && udcLookupKey !== currentUdcKey) {
      udcResult = undefined
      udcLookupKey = ''
    }

    return (
      <div mix={boxStyle} data-dd-metadata-box="true">
        <div mix={headerRow}>
          <span mix={titleStyle}>JD Edwards Data Dictionary</span>
          <span mix={[muted, detailLine]}>{fieldProvenanceLabel(field)}</span>
        </div>
        <SelectField
          id="insp-field-dd-alias"
          label="Populate from DD alias"
          value={field.ddAlias ?? ''}
          options={[
            { value: '', label: 'Select a JDE Data Dictionary alias…' },
            ...JDE_DATA_DICTIONARY.map((entry) => ({
              value: entry.alias,
              label: `${entry.alias} — ${entry.label}${entry.udc ? ` (UDC ${entry.udc.productCode}/${entry.udc.userDefinedCodes})` : ''}`,
            })),
          ]}
          onChange={(alias) => {
            const entry = JDE_DATA_DICTIONARY.find((d) => d.alias === alias)
            if (!entry) {
              return
            }
            aliasInput = entry.alias
            onUpdateField(toFieldPatchFromDd(entry))
          }}
        />
        <div mix={inlineQueryRow}>
          <div mix={inlineQueryInput}>
            <TextField
              id="insp-field-live-dd"
              label="Inspect live DD alias (F9210 / F9200)"
              value={aliasInput}
              placeholder="e.g. LOTS, SRST, or custom alias"
              onChange={(value) => {
                aliasInput = value
                requestRender(handle)
              }}
            />
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={ddLoading || aliasInput.trim() === ''}
            onPress={() => {
              void lookupDd(false)
            }}
          >
            {ddLoading ? 'Looking up…' : 'Lookup DD'}
          </Button>
        </div>
        {renderDdResultSection(ddResult, (entry) => onUpdateField(toFieldPatchFromDd(entry)))}
        {field.udc ? (
          <>
            <div mix={actionRow}>
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  const udc = field.udc
                  if (!udc) {
                    return
                  }
                  const direct = buildDirectF0005UdcBinding(udc.sy, udc.rt)
                  onWireUdcBinding(direct.key, direct.binding)
                }}
              >
                {`Wire direct F0005 lookup (${field.udc.sy}/${field.udc.rt})`}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={udcLoading}
                onPress={() => {
                  const udc = field.udc
                  if (!udc) {
                    return
                  }
                  void previewUdc(udc.sy, udc.rt, false)
                }}
              >
                {udcLoading ? 'Loading F0005…' : 'Preview live F0005'}
              </Button>
            </div>
            {renderUdcResultSection(udcResult)}
          </>
        ) : null}
      </div>
    )
  }
}

export interface DataServiceCatalogSearchProps {
  readonly metadataFacade: StudioJdeMetadataFacade
  readonly onPickObject: (entry: JdeObjectCatalogEntry) => void
}

function catalogEntriesFromResult(
  result: MetadataLookupResult<readonly JdeObjectCatalogEntry[]>,
): readonly JdeObjectCatalogEntry[] {
  let raw: readonly JdeObjectCatalogEntry[] = []
  if (result.status === 'ok') {
    raw = result.data
  } else if (result.status === 'denied' || result.status === 'offline') {
    raw = result.fallback ?? []
  }
  return raw.filter((entry) => entry.kind === 'table' || entry.kind === 'view')
}

/** Live F9860 Object Librarian search panel for Direct AIS Data Service tables and views. */
export function DataServiceCatalogSearch(handle: Handle<DataServiceCatalogSearchProps>) {
  let query = ''
  let loading = false
  let result: MetadataLookupResult<readonly JdeObjectCatalogEntry[]> | undefined
  let searchSeq = 0

  async function runSearch(forceRefresh = false): Promise<void> {
    const seq = ++searchSeq
    loading = true
    requestRender(handle)
    const res = await handle.props.metadataFacade.searchCatalogObjects(query, {
      objectKind: 'all',
      forceRefresh,
      maxPageSize: 30,
    })
    if (seq !== searchSeq) {
      return
    }
    loading = false
    result = res
    requestRender(handle)
  }

  return () => {
    const badge = result ? badgeForMetadataResult(result, 'F9860') : undefined
    const items = result ? catalogEntriesFromResult(result) : []
    return (
      <div mix={boxStyle} data-f9860-catalog-search="true">
        <div mix={headerRow}>
          <span mix={titleStyle}>Search JD Edwards tables & views (F9860)</span>
          {badge ? <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} /> : null}
        </div>
        <div mix={inlineQueryRow}>
          <div mix={inlineQueryInput}>
            <TextField
              id="add-ds-catalog-query"
              label="Table, view, or business description"
              value={query}
              placeholder="e.g. F4108, V4211, Lot Master"
              onChange={(value) => {
                query = value
                requestRender(handle)
              }}
            />
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={loading}
            onPress={() => {
              void runSearch(false)
            }}
          >
            <Icon name="search" size={14} />
            {loading ? 'Searching…' : 'Search catalog'}
          </Button>
        </div>
        {result && result.status !== 'ok' ? (
          <span mix={[muted, detailLine]} data-f9860-status={result.status}>
            {result.message}
          </span>
        ) : null}
        {items.length > 0 ? (
          <div mix={catalogList}>
            {items.slice(0, 8).map((entry) => (
              <button
                key={entry.objectName}
                type="button"
                mix={[catalogItemBtn, on('click', () => handle.props.onPickObject(entry))]}
              >
                <div mix={headerRow}>
                  <strong mix={catalogObjName}>{entry.objectName}</strong>
                  <span mix={catalogKindBadge}>
                    {entry.kind === 'view'
                      ? `View · Sys ${entry.systemCode}`
                      : `Table · Sys ${entry.systemCode}`}
                  </span>
                </div>
                <span mix={[muted, detailLine]}>{entry.title}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    )
  }
}

const boxStyle = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  padding: '10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})

const headerRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  flexWrap: 'wrap',
})

const titleStyle = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})

const detailLine = css({
  fontSize: typeScale.xs,
  lineHeight: 1.4,
})

const inlineQueryRow = css({
  display: 'flex',
  alignItems: 'flex-end',
  gap: '6px',
})

const inlineQueryInput = css({
  flex: '1 1 auto',
  minWidth: 0,
})

const actionRow = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  flexWrap: 'wrap',
})

const resultCard = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  padding: '8px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})

const udcPreviewList = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
})

const udcPreviewRow = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  fontSize: typeScale.xs,
})

const codeChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  borderRadius: '4px',
  padding: '1px 5px',
})

const udcDesc = css({
  color: color.text,
  fontSize: typeScale.xs,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

const catalogList = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  maxHeight: '180px',
  overflowY: 'auto',
})

const catalogItemBtn = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  width: '100%',
  textAlign: 'left',
  padding: '7px 9px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  cursor: 'pointer',
  '&:hover': {
    background: color.surfaceSubtle,
    borderColor: color.brand,
  },
})

const catalogObjName = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.text,
})

const catalogKindBadge = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  borderRadius: '4px',
  padding: '1px 6px',
})
