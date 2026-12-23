/** @jsxImportSource react */
import { useEffect, useState, type ReactNode } from 'react'
import { Platform, StyleSheet, View } from 'react-native'

import { runDurableEffect } from '@tamesystems/durable-effects'
import {
  compileLabelPrintIntent,
  createStackMutationJournalStore,
  executeIntent,
  hasNotSentEvidence,
  requireStackEffectMode,
  type LabelPrinterDriver,
  type StackRuntimeEnv,
} from '@tamesystems/rondo-stacks/core'
import {
  FilterBar,
  FullWidthActions,
  handheldMetrics as m,
  NativeButton,
  NativeText,
  NativeTextField,
  Notice,
  Surface,
  TaskSheet,
} from '@tamesystems/rondo-ui-native'

import {
  DEFAULT_ZPL_TCP_PORT,
  listPairedBluetoothPrinters,
  TEST_LABEL_ZPL,
  validatePrinterSettings,
  type LabelPrinterSettings,
  type LabelPrinterTransport,
  type NativeLabelPrinterModule,
  type PairedBluetoothPrinter,
} from './printer-driver.ts'

export interface PrinterSetupModalProps {
  readonly open: boolean
  readonly settings: LabelPrinterSettings | undefined
  readonly printerDriver: LabelPrinterDriver
  readonly runtimeEnv?: StackRuntimeEnv | undefined
  readonly nativeModule?: NativeLabelPrinterModule | undefined
  readonly onSave: (next: LabelPrinterSettings) => void
  readonly onClose: () => void
}

function parsePortValue(raw: string): number {
  const n = Number(raw.trim())
  return Number.isInteger(n) ? n : DEFAULT_ZPL_TCP_PORT
}

function normalizeAddress(value: string): string {
  const address = value.trim()
  return Platform.OS === 'ios' ||
    validatePrinterSettings({ transport: 'bluetooth', bluetoothAddress: address })
    ? address
    : address.toUpperCase()
}

function buildDraftSettings(
  transport: LabelPrinterTransport,
  host: string,
  portText: string,
  btAddress: string,
  btName: string,
): LabelPrinterSettings {
  if (transport === 'tcp') {
    return { transport: 'tcp', host: host.trim(), port: parsePortValue(portText) }
  }
  return {
    transport: 'bluetooth',
    bluetoothAddress: normalizeAddress(btAddress),
    ...(btName.trim() ? { printerName: btName.trim() } : {}),
  }
}

function renderTcpPrinterFields(options: {
  readonly host: string
  readonly portText: string
  readonly onHostChange: (next: string) => void
  readonly onPortChange: (next: string) => void
}): ReactNode {
  return (
    <Surface>
      <NativeTextField
        label="Printer IP / Hostname"
        onChangeText={options.onHostChange}
        placeholder="192.168.10.42"
        required
        testID="printer-tcp-host"
        value={options.host}
      />
      <NativeTextField
        label="TCP Port"
        numeric
        onChangeText={options.onPortChange}
        placeholder="9100"
        required
        testID="printer-tcp-port"
        value={options.portText}
      />
    </Surface>
  )
}

function renderBluetoothPrinterFields(options: {
  readonly busy: boolean
  readonly paired: readonly PairedBluetoothPrinter[]
  readonly btAddress: string
  readonly btName: string
  readonly onScanPaired: () => void
  readonly onPickDevice: (device: PairedBluetoothPrinter) => void
  readonly onAddressChange: (next: string) => void
}): ReactNode {
  const { busy, paired, btAddress, btName, onScanPaired, onPickDevice, onAddressChange } = options
  return (
    <Surface>
      <NativeButton
        busy={busy}
        fullWidth
        label="Scan Paired Bluetooth Printers"
        onPress={onScanPaired}
        testID="printer-bt-scan"
        variant="tonal"
      />
      {paired.length > 0 ? (
        <View style={styles.pairedList}>
          {paired.map((device) => (
            <NativeButton
              key={device.address}
              fullWidth
              label={`${device.name} (${device.address})`}
              onPress={() => onPickDevice(device)}
              testID={`printer-bt-pick-${device.address}`}
              variant={
                normalizeAddress(btAddress) === normalizeAddress(device.address)
                  ? 'filled'
                  : 'tonal'
              }
            />
          ))}
        </View>
      ) : null}
      <NativeTextField
        label={Platform.OS === 'ios' ? 'Bluetooth accessory identifier' : 'Bluetooth MAC Address'}
        onChangeText={onAddressChange}
        placeholder={Platform.OS === 'ios' ? 'ZQ521A123' : 'AA:BB:CC:DD:EE:FF'}
        required
        testID="printer-bt-address"
        value={btAddress}
      />
      {btName ? <NativeText variant="meta">{`Selected: ${btName}`}</NativeText> : null}
    </Surface>
  )
}

function usePrinterSetupState(
  open: boolean,
  settings: LabelPrinterSettings | undefined,
  nativeModule: NativeLabelPrinterModule | undefined,
) {
  const [transport, setTransport] = useState<LabelPrinterTransport>(settings?.transport ?? 'tcp')
  const [host, setHost] = useState(settings?.host ?? '')
  const [portText, setPortText] = useState(String(settings?.port ?? DEFAULT_ZPL_TCP_PORT))
  const [btAddress, setBtAddress] = useState(settings?.bluetoothAddress ?? '')
  const [btName, setBtName] = useState(settings?.printerName ?? '')
  const [paired, setPaired] = useState<readonly PairedBluetoothPrinter[]>([])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<
    { readonly tone: 'success' | 'danger'; readonly text: string } | undefined
  >(undefined)

  useEffect(() => {
    if (!open) {
      return
    }
    setTransport(settings?.transport ?? 'tcp')
    setHost(settings?.host ?? '')
    setPortText(String(settings?.port ?? DEFAULT_ZPL_TCP_PORT))
    setBtAddress(settings?.bluetoothAddress ?? '')
    setBtName(settings?.printerName ?? '')
    setStatus(undefined)
  }, [open, settings])

  const loadPaired = async () => {
    setBusy(true)
    setStatus(undefined)
    try {
      const devices = await listPairedBluetoothPrinters(nativeModule)
      setPaired(devices)
      if (devices.length === 0) {
        setStatus({
          tone: 'danger',
          text: 'No paired Bluetooth printers found. Pair your Zebra printer in Android Settings first.',
        })
      }
    } catch (caught: unknown) {
      setStatus({
        tone: 'danger',
        text: caught instanceof Error ? caught.message : 'Unable to list paired Bluetooth devices.',
      })
    } finally {
      setBusy(false)
    }
  }

  return {
    transport,
    setTransport,
    host,
    setHost,
    portText,
    setPortText,
    btAddress,
    setBtAddress,
    btName,
    setBtName,
    paired,
    busy,
    setBusy,
    status,
    setStatus,
    loadPaired,
  }
}

const UNCONFIRMED_PRINT =
  'Test label sent to printer (not confirmed). Check the printer before reprinting.'

async function runDurableTestPrint(
  saved: LabelPrinterSettings,
  printer: LabelPrinterDriver,
  env: StackRuntimeEnv | undefined,
): Promise<{ readonly tone: 'success' | 'danger'; readonly text: string }> {
  if (env === undefined || requireStackEffectMode(env) !== 'live') {
    const text =
      env === undefined
        ? 'Durable storage is unavailable; test label was not sent.'
        : 'Test printing is disabled outside live mode; no label was sent.'
    return { tone: 'danger', text }
  }
  const ep =
    saved.transport === 'tcp'
      ? `${saved.host ?? ''}:${saved.port ?? DEFAULT_ZPL_TCP_PORT}`
      : (saved.bluetoothAddress ?? '')
  const req = { label: 'Printer Test', zpl: TEST_LABEL_ZPL, copies: 1, endpoint: ep || undefined }
  const res = await runDurableEffect({
    store: createStackMutationJournalStore(env),
    scopeKey: `printer-setup-test:${saved.transport}:${ep || 'default'}`,
    payload: { intent: compileLabelPrintIntent(req) },
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    terminal: 'release',
    clock: env.now,
    isRejectedError: hasNotSentEvidence,
    dispatch: (attempt) =>
      executeIntent(attempt, { printer, expectedKind: 'print' }).then((out) =>
        out.kind === 'print' && out.receipt.acknowledged
          ? { outcome: 'confirmed' as const, output: true, message: 'Test label printed.' }
          : { outcome: 'uncertain' as const, message: UNCONFIRMED_PRINT },
      ),
  })
  return res.outcome === 'confirmed'
    ? { tone: 'success', text: 'Test label printed.' }
    : { tone: 'danger', text: res.message ?? UNCONFIRMED_PRINT }
}

/** Modal sheet allowing warehouse operators to configure a TCP (:9100) or Bluetooth Zebra ZPL printer. */
export function PrinterSetupModal({
  open,
  settings,
  printerDriver,
  runtimeEnv,
  nativeModule,
  onSave,
  onClose,
}: PrinterSetupModalProps) {
  const s = usePrinterSetupState(open, settings, nativeModule)

  const commitDraft = (): LabelPrinterSettings | undefined => {
    const next = buildDraftSettings(s.transport, s.host, s.portText, s.btAddress, s.btName)
    const err = validatePrinterSettings(next)
    if (err !== undefined) {
      s.setStatus({ tone: 'danger', text: err })
      return undefined
    }
    onSave(next)
    return next
  }

  const handlePrintTest = async () => {
    const saved = commitDraft()
    if (saved === undefined) {
      return
    }
    s.setBusy(true)
    s.setStatus(undefined)
    try {
      s.setStatus(await runDurableTestPrint(saved, printerDriver, runtimeEnv))
    } catch (caught: unknown) {
      s.setStatus({
        tone: 'danger',
        text: caught instanceof Error ? caught.message : 'Failed to send test label.',
      })
    } finally {
      s.setBusy(false)
    }
  }

  return (
    <TaskSheet
      onClose={onClose}
      open={open}
      subtitle="Connect a Zebra or Honeywell ZPL thermal printer"
      testID="printer-setup-sheet"
      title="Label Printer Setup"
    >
      {s.status ? (
        <Notice
          message={s.status.text}
          testID="printer-setup-status"
          title={s.status.tone === 'success' ? 'Printer ready' : 'Check printer connection'}
          tone={s.status.tone}
        />
      ) : null}
      <FilterBar
        onChange={(val) => s.setTransport(val === 'bluetooth' ? 'bluetooth' : 'tcp')}
        options={[
          { value: 'tcp', label: 'Network TCP (:9100)' },
          { value: 'bluetooth', label: 'Bluetooth SPP' },
        ]}
        testID="printer-transport-bar"
        value={s.transport}
      />
      {s.transport === 'tcp'
        ? renderTcpPrinterFields({
            host: s.host,
            portText: s.portText,
            onHostChange: s.setHost,
            onPortChange: s.setPortText,
          })
        : renderBluetoothPrinterFields({
            busy: s.busy,
            paired: s.paired,
            btAddress: s.btAddress,
            btName: s.btName,
            onScanPaired: () => {
              void s.loadPaired()
            },
            onPickDevice: (device) => {
              s.setBtAddress(device.address)
              s.setBtName(device.name)
            },
            onAddressChange: s.setBtAddress,
          })}
      <FullWidthActions>
        <NativeButton
          busy={s.busy}
          fullWidth
          label="Print Test Label"
          onPress={() => {
            void handlePrintTest()
          }}
          testID="printer-test-btn"
          variant="tonal"
        />
        <NativeButton
          disabled={s.busy}
          fullWidth
          label="Save Printer"
          onPress={() => {
            if (commitDraft() !== undefined) {
              s.setStatus({ tone: 'success', text: 'Printer settings saved.' })
            }
          }}
          testID="printer-save-btn"
          variant="filled"
        />
      </FullWidthActions>
    </TaskSheet>
  )
}

const styles = StyleSheet.create({
  pairedList: {
    gap: m.space2,
  },
})
