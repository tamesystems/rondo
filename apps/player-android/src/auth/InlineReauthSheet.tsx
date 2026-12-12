/** @jsxImportSource react */
import { useState } from 'react'

import {
  FullWidthActions,
  NativeButton,
  NativeTextField,
  Notice,
  TaskSheet,
} from '@tamesystems/rondo-ui-native'

import type { AndroidOidcConfig } from '../config/mdm-config.ts'
import type { AuthMode } from './secure-session.ts'

export interface InlineReauthSheetProps {
  readonly open: boolean
  readonly reason: string
  readonly authMode: AuthMode
  readonly baseUrl: string
  readonly userId: string
  readonly environment?: string | undefined
  readonly oidcConfig?: AndroidOidcConfig | undefined
  readonly busy: boolean
  readonly error: string | undefined
  readonly onSubmitPassword: (password: string) => void
  readonly onSubmitOidcSso?: (() => void) | undefined
  readonly onSignOut: () => void
  readonly onDismiss: () => void
}

/**
 * Non-destructive inline re-authentication sheet displayed over the active Stack screen
 * when AIS rejects a token (HTTP 444 / 401). Swaps in a refreshed `EnterpriseOne` client
 * without unmounting `StackSession` or losing unsaved operator work.
 */
export function InlineReauthSheet({
  open,
  reason,
  authMode,
  baseUrl,
  userId,
  environment,
  oidcConfig,
  busy,
  error,
  onSubmitPassword,
  onSubmitOidcSso,
  onSignOut,
  onDismiss,
}: InlineReauthSheetProps) {
  const [password, setPassword] = useState('')
  const showSso = oidcConfig !== undefined && onSubmitOidcSso !== undefined

  return (
    <TaskSheet
      onClose={onDismiss}
      open={open}
      subtitle="Your in-progress form and scan data are safely preserved."
      testID="reauth-modal"
      title="Session Expired — Sign In Again"
    >
      <Notice
        message={reason}
        testID="reauth-reason"
        title="Re-authentication required"
        tone="warning"
      />
      {error ? (
        <Notice
          message={error}
          testID="reauth-error"
          title="Could not renew session"
          tone="danger"
        />
      ) : null}
      <NativeTextField
        editable={false}
        label="AIS Server"
        onChangeText={() => {}}
        testID="reauth-url"
        value={baseUrl || 'EnterpriseOne Session'}
      />
      <NativeTextField
        editable={false}
        label="JDE User ID"
        onChangeText={() => {}}
        testID="reauth-user"
        value={environment ? `${userId} (${environment})` : userId}
      />
      {showSso ? (
        <FullWidthActions>
          <NativeButton
            busy={busy}
            busyLabel="Signing in with SSO…"
            fullWidth
            label="Sign In with SSO (OIDC)"
            onPress={onSubmitOidcSso}
            testID="reauth-sso-submit"
            variant="filled"
          />
        </FullWidthActions>
      ) : null}
      {authMode === 'token' || !showSso ? (
        <>
          <NativeTextField
            label="JDE Password"
            onChangeText={setPassword}
            placeholder="Re-enter password to resume"
            required
            secureTextEntry
            testID="reauth-password"
            value={password}
          />
          <FullWidthActions>
            <NativeButton
              busy={busy}
              busyLabel="Renewing session…"
              disabled={password.trim() === ''}
              fullWidth
              label="Resume Session"
              onPress={() => {
                const pwd = password
                setPassword('')
                onSubmitPassword(pwd)
              }}
              testID="reauth-submit"
              variant={showSso ? 'tonal' : 'filled'}
            />
          </FullWidthActions>
        </>
      ) : null}
      <FullWidthActions>
        <NativeButton
          disabled={busy}
          fullWidth
          label="Sign Out and Switch User"
          onPress={onSignOut}
          testID="reauth-signout"
          variant="text"
        />
      </FullWidthActions>
    </TaskSheet>
  )
}
