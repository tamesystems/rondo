import { css, type RemixNode } from 'remix/component'

import {
  formatDisplayValue,
  type MemoryTagBridge,
  type StackSpec,
  type TagQuality,
} from '@tamesystems/rondo-stacks/core'
import {
  Button,
  color,
  font,
  Icon,
  Select,
  StatusBadge,
  SwitchField,
  TextInput,
  typeScale,
} from '@tamesystems/rondo-ui'

export interface IgnitionSimBarProps {
  readonly spec: StackSpec
  readonly bridge: MemoryTagBridge
  readonly gatewayConnected: boolean
  readonly perspectiveDark: boolean
  readonly reauthSimulated: boolean
  readonly onToggleGateway: () => void
  readonly onToggleDarkTheme: () => void
  readonly onToggleReauth: () => void
  readonly onResetTags: () => void
  readonly onAddSampleTags?: (() => void) | undefined
  readonly targetEnabled?: boolean | undefined
  readonly onEnableTarget?: (() => void) | undefined
  readonly onExit: () => void
}

const QUALITIES: readonly TagQuality[] = ['good', 'uncertain', 'bad', 'unknown']

function parseTagInputValue(raw: string, dataType?: 'string' | 'number' | 'boolean'): unknown {
  if (dataType === 'number') {
    const num = Number(raw)
    return raw.trim() !== '' && Number.isFinite(num) ? num : raw
  }
  return raw
}

function renderIgnitionTagAction(
  hasDeclaredTags: boolean,
  onResetTags: () => void,
  onAddSampleTags?: () => void,
): RemixNode {
  if (hasDeclaredTags) {
    return (
      <Button size="sm" variant="ghost" onPress={onResetTags}>
        Reset PLC tags
      </Button>
    )
  }
  return onAddSampleTags ? (
    <Button size="sm" variant="secondary" onPress={onAddSampleTags}>
      Add sample PLC tags
    </Button>
  ) : null
}

function renderEnableIgnitionButton(options: IgnitionSimBarProps): RemixNode {
  if (options.targetEnabled !== false || !options.onEnableTarget) {
    return null
  }
  return (
    <Button size="sm" variant="primary" onPress={options.onEnableTarget}>
      Enable Ignition HMI
    </Button>
  )
}

function renderIgnitionSimBarTop(
  options: IgnitionSimBarProps,
  hasDeclaredTags: boolean,
): RemixNode {
  return (
    <div mix={simBarTop}>
      <div mix={titleRow}>
        <strong mix={simTitle}>Ignition HMI Simulator</strong>
        <StatusBadge
          icon={options.gatewayConnected ? 'check' : 'alert'}
          tone={options.gatewayConnected ? 'success' : 'danger'}
          label={options.gatewayConnected ? 'Gateway Online' : 'Gateway Disconnected'}
        />
        {options.targetEnabled === false ? (
          <StatusBadge icon="alert" tone="warning" label="Preview only · target not enabled" />
        ) : null}
      </div>
      <div mix={simActions}>
        {renderEnableIgnitionButton(options)}
        {renderIgnitionTagAction(hasDeclaredTags, options.onResetTags, options.onAddSampleTags)}
        <Button
          size="sm"
          variant={options.perspectiveDark ? 'primary' : 'secondary'}
          onPress={options.onToggleDarkTheme}
        >
          {options.perspectiveDark ? 'Perspective Dark: On' : 'Perspective Dark'}
        </Button>
        <Button
          size="sm"
          variant={options.reauthSimulated ? 'danger' : 'secondary'}
          onPress={options.onToggleReauth}
        >
          {options.reauthSimulated
            ? 'Dismiss session expiry (444)'
            : 'Simulate session expiry (444)'}
        </Button>
        <Button
          size="sm"
          variant={options.gatewayConnected ? 'secondary' : 'danger'}
          onPress={options.onToggleGateway}
        >
          {options.gatewayConnected ? 'Simulate Gateway Drop' : 'Reconnect Gateway'}
        </Button>
        <Button size="sm" variant="ghost" onPress={options.onExit}>
          Exit preview
        </Button>
      </div>
    </div>
  )
}

/** Interactive mock PLC / OPC-UA tag simulator & Gateway disconnect controls for Ignition HMI Preview. */
export function renderIgnitionSimBar(options: IgnitionSimBarProps): RemixNode {
  const declared = Object.entries(options.spec.tags ?? {})
  const snapshot = options.bridge.getSnapshot()
  const writes = options.bridge.getWriteLog().slice(-4).reverse()

  return (
    <div mix={simBar} data-ignition-sim-bar="true">
      {renderIgnitionSimBarTop(options, declared.length > 0)}

      {declared.length === 0 ? null : (
        <details mix={tagGrid}>
          <summary mix={tagSummary}>
            <Icon name="chevronRight" size={12} />
            {`PLC tags (${declared.length})`}
          </summary>
          {declared.map(([key, tagSpec]) => {
            const entry = snapshot[key]
            const currentVal = entry?.value ?? ''
            const quality = entry?.quality ?? 'unknown'
            const setValue = (nextVal: unknown) =>
              options.bridge.setTag(key, {
                value: nextVal,
                quality,
                timestamp: Date.now(),
                sourcePath: tagSpec.defaultPath,
              })
            return (
              <div key={key} mix={tagRow}>
                <div mix={tagMeta}>
                  {tagSpec.dataType === 'boolean' ? (
                    <SwitchField
                      label={tagSpec.label}
                      checked={currentVal === true}
                      onChange={setValue}
                    />
                  ) : (
                    <span mix={tagLabel}>{tagSpec.label}</span>
                  )}
                  <span mix={tagPath}>
                    {`${key} · ${tagSpec.mode.toUpperCase()}${tagSpec.defaultPath ? ` · ${tagSpec.defaultPath}` : ''}`}
                  </span>
                </div>
                {tagSpec.dataType === 'boolean' ? null : (
                  <TextInput
                    type="text"
                    size="xs"
                    monospace
                    ariaLabel={`PLC tag value for ${tagSpec.label}`}
                    value={formatDisplayValue(currentVal)}
                    onChange={(rawVal) => setValue(parseTagInputValue(rawVal, tagSpec.dataType))}
                  />
                )}
                <Select
                  ariaLabel={`OPC-UA quality for ${tagSpec.label}`}
                  size="xs"
                  width="auto"
                  value={quality}
                  options={QUALITIES.map((q) => ({ value: q, label: q.toUpperCase() }))}
                  onChange={(nextVal) => {
                    const nextQ = nextVal as TagQuality
                    options.bridge.setTag(key, {
                      value: entry?.value ?? null,
                      quality: nextQ,
                      timestamp: Date.now(),
                      sourcePath: tagSpec.defaultPath,
                    })
                  }}
                />
              </div>
            )
          })}
        </details>
      )}

      {writes.length > 0 ? (
        <div mix={writeLogBox}>
          <span mix={writeLogLabel}>Recent PLC Handshake Writes:</span>
          {writes.map((entry, idx) => (
            <span key={`${entry.tagKey}-${entry.timestamp}-${idx}`} mix={writeChip}>
              {`${entry.tagKey} = ${String(entry.value)}`}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

const simBar = css({
  display: 'grid',
  gap: '6px',
  padding: '7px 10px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const simBarTop = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '8px',
})
const titleRow = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const simTitle = css({ fontSize: typeScale.sm, color: color.text })
const simActions = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px',
  // Tighter buttons keep all six actions on one row at 1000px, in a wide system font too.
  '@media (max-width: 1180px)': { '& button': { paddingInline: '8px' } },
})
const tagGrid = css({
  display: 'grid',
  gap: '6px',
  '&[open] > summary svg': { transform: 'rotate(90deg)' },
})
const tagSummary = css({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  listStyle: 'none',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  '&::-webkit-details-marker': { display: 'none' },
  '& svg': { transition: 'transform 120ms ease' },
})
const tagRow = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  whiteSpace: 'nowrap',
  padding: '3px 8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const tagMeta = css({ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 })
const tagLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const tagPath = css({ fontSize: typeScale.xxs, fontFamily: font.mono, color: color.textSecondary })
const writeLogBox = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  paddingTop: '4px',
  borderTop: `1px solid ${color.border}`,
})
const writeLogLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.textSecondary })
const writeChip = css({
  fontSize: typeScale.xs,
  fontFamily: font.mono,
  padding: '2px 7px',
  borderRadius: '999px',
  background: color.brandTint,
  color: color.brand,
})
