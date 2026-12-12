/** @jsxImportSource react */
import { useEffect, useState } from 'react'

import {
  FullWidthActions,
  NativeButton,
  NativeTextField,
  Notice,
  ScanField,
  Surface,
  TaskSheet,
} from '@tamesystems/rondo-ui-native'

// Shared-device shift handoff & idle auto-lock for rugged warehouse handhelds.
// Preserves device MDM, AIS endpoint, and ZPL printer configuration across operator shifts.

const BADGE_PREFIX_RE = /^(?:OP|BADGE|EMP|USER)[:\-_](.+)$/i

export interface ParsedOperatorBadge {
  readonly userId: string
  readonly raw: string
}

/** Extracts a JD Edwards operator user ID from a scanned employee badge barcode (e.g. `OP:JSMITH`). */
export function parseOperatorBadge(raw: string): ParsedOperatorBadge | undefined {
  const clean = raw.trim()
  if (clean === '') {
    return undefined
  }
  const match = BADGE_PREFIX_RE.exec(clean)
  const userId = (match?.[1] ?? clean).trim().toUpperCase()
  return userId === '' ? undefined : { userId, raw: clean }
}

export interface ShiftHandoffSheetProps {
  readonly open: boolean
  readonly lockedByIdle: boolean
  readonly currentUserId: string
  readonly busy: boolean
  readonly error: string | undefined
  readonly onSwitchOperator: (creds: { readonly userId: string; readonly password: string }) => void
  readonly onBiometricUnlock?: (() => void) | undefined
  readonly onClose: () => void
}

/**
 * Shared-device Shift Handoff & Idle Lock modal allowing incoming operators to scan their
 * badge or type their JDE User ID + Password/PIN to take over the device without wiping
 * managed server or thermal printer settings.
 */
export function ShiftHandoffSheet({
  open,
  lockedByIdle,
  currentUserId,
  busy,
  error,
  onSwitchOperator,
  onBiometricUnlock,
  onClose,
}: ShiftHandoffSheetProps) {
  const [badgeScan, setBadgeScan] = useState('')
  const [userId, setUserId] = useState(lockedByIdle ? currentUserId : '')
  const [password, setPassword] = useState('')

  useEffect(() => {
    if (open) {
      setBadgeScan('')
      setUserId(lockedByIdle ? currentUserId : '')
      setPassword('')
    }
  }, [currentUserId, lockedByIdle, open])

  const handleBadgeScan = (raw: string) => {
    const parsed = parseOperatorBadge(raw)
    if (parsed !== undefined) {
      setUserId(parsed.userId)
      setBadgeScan('')
    }
  }

  const canSubmit = userId.trim() !== '' && password.trim() !== ''

  return (
    <TaskSheet
      onClose={lockedByIdle ? () => undefined : onClose}
      open={open}
      subtitle={
        lockedByIdle
          ? `Session locked after inactivity (${currentUserId}). Verify credentials or scan a badge to resume.`
          : `Current operator: ${currentUserId}. Scan an incoming badge to switch shifts without resetting device setup.`
      }
      testID="shift-handoff-sheet"
      title={lockedByIdle ? 'Handheld Locked — Unlock Shift' : 'Switch Shift Operator'}
    >
      {error ? (
        <Notice message={error} testID="shift-handoff-error" title="Switch failed" tone="danger" />
      ) : null}
      <Surface>
        <ScanField
          clearOnScan
          label="Scan Operator Badge"
          onChangeText={setBadgeScan}
          onScan={handleBadgeScan}
          placeholder="Scan badge barcode (e.g. OP:JSMITH)"
          scannerMode={false}
          testID="shift-badge-scan"
          value={badgeScan}
        />
        <NativeTextField
          autoCapitalize="characters"
          label="JDE User ID"
          onChangeText={setUserId}
          placeholder="Enter incoming JDE User ID"
          required
          testID="shift-user-id"
          value={userId}
        />
        <NativeTextField
          label="Password or Shift PIN"
          onChangeText={setPassword}
          placeholder="Enter password or PIN"
          required
          secureTextEntry
          testID="shift-password"
          value={password}
        />
        <FullWidthActions>
          <NativeButton
            busy={busy}
            busyLabel="Switching operator…"
            disabled={!canSubmit || busy}
            fullWidth
            label={lockedByIdle ? 'Unlock Device' : 'Switch Operator'}
            onPress={() => onSwitchOperator({ userId: userId.trim(), password })}
            testID="shift-submit-btn"
            variant="filled"
          />
          {lockedByIdle && onBiometricUnlock !== undefined ? (
            <NativeButton
              disabled={busy}
              fullWidth
              label="Unlock with Biometrics / Face ID"
              onPress={onBiometricUnlock}
              testID="shift-biometric-btn"
              variant="tonal"
            />
          ) : null}
          {!lockedByIdle ? (
            <NativeButton
              disabled={busy}
              fullWidth
              label="Cancel"
              onPress={onClose}
              testID="shift-cancel-btn"
              variant="tonal"
            />
          ) : null}
        </FullWidthActions>
      </Surface>
    </TaskSheet>
  )
}
