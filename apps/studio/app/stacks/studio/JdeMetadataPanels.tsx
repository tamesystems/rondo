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

import { createScopedAsyncGuard } from './document-revision.ts'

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
): { readonly entry: JdeDataDictionaryEntry; readonly isFallback: boolean } | undefined {
  if (res.status === 'ok') {
    return { entry: res.data, isFallback: false }
  }
  if ((res.status === 'denied' || res.status === 'offline') && res.fallback !== undefined) {
    return { entry: res.fallback, isFallback: true }
  }
  return undefined
}

function renderDdResultSection(options: {
  readonly ddResult: MetadataLookupResult<JdeDataDictionaryEntry, undefined> | undefined
  readonly loading: boolean
  readonly onRefresh: () => void
  readonly onApply: (entry: JdeDataDictionaryEntry) => void
}): RemixNode {
  const { ddResult, loading, onRefresh, onApply } = options
  if (ddResult === undefined) {
    return null
  }
  const badge = badgeForMetadataResult(ddResult, 'F9210')
  const applyInfo = resolveDdEntryForApply(ddResult)
  const detailText =
    ddResult.status === 'ok'
      ? `${ddResult.data.alias} · ${ddResult.data.label} (${ddResult.data.fieldKind}, max ${ddResult.data.maxLength}${ddResult.data.udc ? `, UDC ${ddResult.data.udc.productCode}/${ddResult.data.udc.userDefinedCodes}` : ''})`
      : ddResult.message
  return (
    <div mix={resultCard} data-dd-lookup-status={ddResult.status}>
      <div mix={headerRow}>
        <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
        <div mix={miniActionGroup}>
          <Button
            size="sm"
            variant="ghost"
            disabled={loading}
            ariaLabel="Refresh live DD alias lookup"
            onPress={onRefresh}
          >
            <Icon name="rotate" size={13} />
          </Button>
          {applyInfo ? (
            <Button size="sm" variant="secondary" onPress={() => onApply(applyInfo.entry)}>
              {applyInfo.isFallback
                ? `Use built-in ${applyInfo.entry.alias}`
                : `Apply ${applyInfo.entry.alias}`}
            </Button>
          ) : null}
        </div>
      </div>
      <span mix={[muted, detailLine]}>{detailText}</span>
    </div>
  )
}

function renderUdcResultSection(options: {
  readonly udcResult: MetadataLookupResult<readonly UdcOption[]> | undefined
  readonly expanded: boolean
  readonly loading: boolean
  readonly onToggleExpand: () => void
  readonly onRefresh: () => void
}): RemixNode {
  const { udcResult, expanded, loading, onToggleExpand, onRefresh } = options
  if (udcResult === undefined) {
    return null
  }
  const badge = badgeForMetadataResult(udcResult, 'F0005')
  const items = udcResult.status === 'ok' ? udcResult.data : []
  const visibleItems = expanded ? items : items.slice(0, 6)
  return (
    <div mix={resultCard} data-udc-lookup-status={udcResult.status}>
      <div mix={headerRow}>
        <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
        <div mix={miniActionGroup}>
          {udcResult.status === 'ok' ? (
            <span mix={[muted, detailLine]}>
              {`${items.length} ${items.length === 1 ? 'code' : 'codes'}`}
            </span>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={loading}
            ariaLabel="Refresh live F0005 UDC values"
            onPress={onRefresh}
          >
            <Icon name="rotate" size={13} />
          </Button>
        </div>
      </div>
      {udcResult.status === 'ok' ? (
        <div mix={udcPreviewList}>
          {visibleItems.map((item) => (
            <div key={item.code} mix={udcPreviewRow}>
              <code mix={codeChip}>{item.code === ' ' ? 'blank' : item.code}</code>
              <span mix={udcDesc} title={item.description}>
                {item.description}
              </span>
            </div>
          ))}
          {items.length > 6 ? (
            <div mix={udcToggleRow}>
              <Button size="sm" variant="ghost" onPress={onToggleExpand}>
                {expanded ? 'Show fewer codes' : `Show all ${items.length} codes`}
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <span mix={[muted, detailLine]}>{udcResult.message}</span>
      )}
    </div>
  )
}

const DD_ALIAS_SELECT_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: '', label: 'Select a JDE Data Dictionary alias…' },
  ...JDE_DATA_DICTIONARY.map((entry) => ({
    value: entry.alias,
    label: `${entry.alias} — ${entry.label}${entry.udc ? ` (UDC ${entry.udc.productCode}/${entry.udc.userDefinedCodes})` : ''}`,
  })),
]

function renderUdcControlsSection(options: {
  readonly udc: NonNullable<FormFieldSpec['udc']>
  readonly udcLoading: boolean
  readonly udcExpanded: boolean
  readonly udcResult: MetadataLookupResult<readonly UdcOption[]> | undefined
  readonly onWireUdcBinding: (key: string, binding: OrchestrationBinding) => void
  readonly onPreviewUdc: (forceRefresh: boolean) => void
  readonly onToggleExpand: () => void
}): RemixNode {
  const { udc, udcLoading, udcExpanded, udcResult } = options
  return (
    <>
      <div mix={actionRow}>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            const direct = buildDirectF0005UdcBinding(udc.sy, udc.rt)
            options.onWireUdcBinding(direct.key, direct.binding)
          }}
        >
          {`Wire F0005 (${udc.sy}/${udc.rt})`}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={udcLoading}
          onPress={() => options.onPreviewUdc(false)}
        >
          {udcLoading ? 'Loading…' : 'Preview live F0005'}
        </Button>
      </div>
      {renderUdcResultSection({
        udcResult,
        expanded: udcExpanded,
        loading: udcLoading,
        onToggleExpand: options.onToggleExpand,
        onRefresh: () => options.onPreviewUdc(true),
      })}
    </>
  )
}

const udcKey = (field: FormFieldSpec) => (field.udc ? `${field.udc.sy}/${field.udc.rt}` : '')
const resolveFacade = (p: FieldMetadataLookupBoxProps) =>
  p.metadataFacade ?? createStudioJdeMetadataFacade({ enterpriseOne: p.enterpriseOne })

/** Field Inspector Data Dictionary + live F9210 / F0005 UDC lookup panel. */
export function FieldMetadataLookupBox(handle: Handle<FieldMetadataLookupBoxProps>) {
  let aliasInput = handle.props.field.ddAlias ?? ''
  let lastFieldId = handle.props.field.id
  let lastFacade: object | undefined = handle.props.metadataFacade ?? handle.props.enterpriseOne
  let facadeRev = 0
  let ddResult: MetadataLookupResult<JdeDataDictionaryEntry, undefined> | undefined
  let udcExpanded = false
  let udcResult: MetadataLookupResult<readonly UdcOption[]> | undefined
  let udcLookupKey = ''
  const scope = (k: string) => ({ documentId: lastFieldId, revision: facadeRev, ownerKey: k })
  const ddGuard = createScopedAsyncGuard(() => scope('dd'), handle.signal)
  const udcGuard = createScopedAsyncGuard(() => scope(udcKey(handle.props.field)), handle.signal)

  async function lookupDd(forceRefresh = false): Promise<void> {
    const query = aliasInput.trim()
    if (query === '') {
      return
    }
    const token = ddGuard.begin(scope('dd'))
    requestRender(handle)
    const res = await resolveFacade(handle.props).lookupDataDictionaryAlias(query, { forceRefresh })
    if (!ddGuard.isCurrent(token)) {
      return
    }
    ddGuard.invalidate()
    ddResult = res
    requestRender(handle)
  }

  async function previewUdc(sy: string, rt: string, forceRefresh = false): Promise<void> {
    udcLookupKey = `${sy}/${rt}`
    const token = udcGuard.begin(scope(udcLookupKey))
    requestRender(handle)
    const res = await resolveFacade(handle.props).lookupUdcValues(sy, rt, { forceRefresh })
    if (!udcGuard.isCurrent(token)) {
      return
    }
    udcGuard.invalidate()
    udcResult = res
    requestRender(handle)
  }

  return () => {
    const { field, onUpdateField, onWireUdcBinding } = handle.props
    const curFacade: object | undefined = handle.props.metadataFacade ?? handle.props.enterpriseOne
    if (curFacade !== lastFacade) {
      lastFacade = curFacade
      facadeRev += 1
      ddResult = udcResult = undefined
      udcExpanded = false
      udcLookupKey = ''
    }
    if (field.id !== lastFieldId) {
      lastFieldId = field.id
      aliasInput = field.ddAlias ?? ''
      ddResult = undefined
      udcResult = undefined
      udcExpanded = false
      udcLookupKey = ''
    }
    const currentUdcKey = udcKey(field)
    if (udcLookupKey !== '' && udcLookupKey !== currentUdcKey) {
      udcResult = undefined
      udcExpanded = false
      udcLookupKey = ''
    }
    const ddLoading = ddGuard.isPending(scope('dd'))
    const udcLoading = udcGuard.isPending(scope(currentUdcKey))

    return (
      <div mix={boxStyle} data-dd-metadata-box="true">
        <div mix={headerRow}>
          <span mix={titleStyle}>JD Edwards Data Dictionary</span>
          <span mix={provenancePill}>{fieldProvenanceLabel(field)}</span>
        </div>
        <SelectField
          id="insp-field-dd-alias"
          label="Populate from DD alias"
          value={field.ddAlias ?? ''}
          options={DD_ALIAS_SELECT_OPTIONS}
          onChange={(alias) => {
            const entry = JDE_DATA_DICTIONARY.find((d) => d.alias === alias)
            if (!entry) {
              return
            }
            aliasInput = entry.alias
            onUpdateField(toFieldPatchFromDd(entry))
          }}
        />
        <div
          mix={[
            inlineQueryRow,
            on('keydown', (event) => {
              if (event.key === 'Enter' && !ddLoading && aliasInput.trim() !== '') {
                event.preventDefault()
                void lookupDd(false)
              }
            }),
          ]}
        >
          <div mix={inlineQueryInput}>
            <TextField
              id="insp-field-live-dd"
              label="Live DD lookup (F9210)"
              value={aliasInput}
              placeholder="LOTS, SRST, or custom alias"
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
        {renderDdResultSection({
          ddResult,
          loading: ddLoading,
          onRefresh: () => void lookupDd(true),
          onApply: (entry) => onUpdateField(toFieldPatchFromDd(entry)),
        })}
        {field.udc
          ? renderUdcControlsSection({
              udc: field.udc,
              udcLoading,
              udcExpanded,
              udcResult,
              onWireUdcBinding,
              onPreviewUdc: (forceRefresh) => {
                const udc = field.udc
                if (udc) {
                  void previewUdc(udc.sy, udc.rt, forceRefresh)
                }
              },
              onToggleExpand: () => {
                udcExpanded = !udcExpanded
                requestRender(handle)
              },
            })
          : null}
      </div>
    )
  }
}

export interface DataServiceCatalogSearchProps {
  readonly metadataFacade: StudioJdeMetadataFacade
  readonly selectedObjectName?: string | undefined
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
  let lastFacade = handle.props.metadataFacade
  let facadeRev = 0
  let result: MetadataLookupResult<readonly JdeObjectCatalogEntry[]> | undefined
  const scope = () => ({ documentId: 'f9860-catalog', revision: facadeRev, ownerKey: 'catalog' })
  const guard = createScopedAsyncGuard(scope, handle.signal)

  async function runSearch(forceRefresh = false): Promise<void> {
    const token = guard.begin(scope())
    requestRender(handle)
    const res = await handle.props.metadataFacade.searchCatalogObjects(query, {
      objectKind: 'all',
      forceRefresh,
      maxPageSize: 30,
    })
    if (!guard.isCurrent(token)) {
      return
    }
    guard.invalidate()
    result = res
    requestRender(handle)
  }

  return () => {
    if (handle.props.metadataFacade !== lastFacade) {
      lastFacade = handle.props.metadataFacade
      facadeRev += 1
      result = undefined
    }
    const loading = guard.isPending(scope())
    const badge = result ? badgeForMetadataResult(result, 'F9860') : undefined
    const items = result ? catalogEntriesFromResult(result) : []
    const selectedUpper = (handle.props.selectedObjectName ?? '').trim().toUpperCase()
    return (
      <div mix={boxStyle} data-f9860-catalog-search="true">
        <div mix={headerRow}>
          <span mix={titleStyle}>Search JD Edwards tables & views (F9860)</span>
          <div mix={miniActionGroup}>
            {badge ? <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} /> : null}
            {result ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={loading}
                ariaLabel="Refresh F9860 catalog search"
                onPress={() => {
                  void runSearch(true)
                }}
              >
                <Icon name="rotate" size={13} />
              </Button>
            ) : null}
          </div>
        </div>
        <div
          mix={[
            inlineQueryRow,
            on('keydown', (event) => {
              if (event.key === 'Enter' && !loading) {
                event.preventDefault()
                void runSearch(false)
              }
            }),
          ]}
        >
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
            {items.slice(0, 8).map((entry) => {
              const isSelected = selectedUpper !== '' && selectedUpper === entry.objectName
              return (
                <button
                  key={entry.objectName}
                  type="button"
                  data-catalog-selected={isSelected ? 'true' : undefined}
                  mix={[
                    catalogItemBtn,
                    isSelected ? catalogItemSelected : undefined,
                    on('click', () => handle.props.onPickObject(entry)),
                  ]}
                >
                  <div mix={headerRow}>
                    <span mix={catalogNameGroup}>
                      <strong mix={catalogObjName}>{entry.objectName}</strong>
                      {isSelected ? <Icon name="check" size={13} color={color.brand} /> : null}
                    </span>
                    <span mix={entry.kind === 'view' ? catalogViewBadge : catalogTableBadge}>
                      {entry.kind === 'view'
                        ? `View · Sys ${entry.systemCode}`
                        : `Table · Sys ${entry.systemCode}`}
                    </span>
                  </div>
                  <span mix={[muted, detailLine]}>{entry.title}</span>
                </button>
              )
            })}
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
  gap: '6px',
  flexWrap: 'wrap',
})

const miniActionGroup = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
})

const titleStyle = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})

const provenancePill = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.textSecondary,
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '4px',
  padding: '1px 5px',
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
  gap: '3px',
  maxHeight: '164px',
  overflowY: 'auto',
})

const udcPreviewRow = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  fontSize: typeScale.xs,
  padding: '1px 0',
})

const udcToggleRow = css({
  display: 'flex',
  justifyContent: 'flex-start',
  paddingTop: '2px',
})

const codeChip = css({
  flex: '0 0 auto',
  minWidth: '42px',
  textAlign: 'center',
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
  maxHeight: '188px',
  overflowY: 'auto',
  paddingRight: '2px',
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

const catalogItemSelected = css({
  borderColor: color.brand,
  background: color.brandTint,
})

const catalogNameGroup = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
})

const catalogObjName = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.text,
})

const catalogTableBadge = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  borderRadius: '4px',
  padding: '1px 6px',
})

const catalogViewBadge = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.brand,
  background: color.brandTint,
  border: `1px solid ${color.brandTintStrong}`,
  borderRadius: '4px',
  padding: '1px 6px',
})
