import { css, type Handle, type RemixNode } from 'remix/component'

import type {
  StacksWorkbenchAppProps,
  StagePreviewMode,
  WorkbenchMode,
} from '@tamesystems/rondo-studio/workbench'
import {
  Button,
  color,
  darkThemeScope,
  density,
  font,
  Icon,
  requestRender,
  StateScreen,
  type ThemeMode,
} from '@tamesystems/rondo-ui'

import { darkTealAccent } from './dark-accent.ts'

type StudioComponent = (handle: Handle<StacksWorkbenchAppProps>) => () => RemixNode

export interface StudioPageProps {
  readonly header: RemixNode
  readonly theme: ThemeMode
  readonly mode?: WorkbenchMode | undefined
  readonly preview?: StagePreviewMode | undefined
  readonly stack?: string | undefined
  readonly onToggleTheme: () => void
  readonly onModeChange: (mode: WorkbenchMode) => void
  readonly onNavigate: (href: string) => void
}

let cachedWorkbench: StudioComponent | undefined

export function StudioPage(handle: Handle<StudioPageProps>) {
  let workbench: StudioComponent | undefined = cachedWorkbench
  let loadError: string | undefined
  let loading = workbench === undefined

  const loadWorkbench = () => {
    if (workbench !== undefined) {
      return
    }
    loading = true
    loadError = undefined
    void import('@tamesystems/rondo-studio/workbench')
      .then((mod) => {
        cachedWorkbench = mod.StacksWorkbenchApp
        workbench = mod.StacksWorkbenchApp
        loading = false
        requestRender(handle)
      })
      .catch((caught: unknown) => {
        loadError = caught instanceof Error ? caught.message : String(caught)
        loading = false
        requestRender(handle)
      })
  }

  if (workbench === undefined) {
    handle.queueTask(() => {
      loadWorkbench()
    })
  }

  return () => {
    const { header, theme, mode, preview, stack, onToggleTheme, onModeChange, onNavigate } =
      handle.props
    if (workbench !== undefined) {
      const Workbench = workbench
      return (
        <Workbench
          defaultOfflineSandbox
          header={header}
          theme={theme}
          initialMode={mode}
          initialPreview={preview}
          initialStackId={stack}
          onModeChange={onModeChange}
          onToggleTheme={onToggleTheme}
        />
      )
    }
    return (
      <div
        class={theme === 'dark' ? 'oj-color-invert' : undefined}
        data-theme={theme}
        aria-busy={loading ? 'true' : undefined}
        mix={[fallbackShell, theme === 'dark' ? darkThemeScope : undefined]}
      >
        {header}
        <main mix={[fallbackMain, theme === 'dark' ? darkTealAccent : undefined]}>
          {loadError !== undefined ? (
            <StateScreen
              icon="alert"
              tone="danger"
              title="Could not load Rondo Studio"
              message={loadError}
              actions={
                <>
                  <Button variant="primary" onPress={loadWorkbench}>
                    <Icon name="rotate" size={14} />
                    Retry Loading Studio
                  </Button>
                  <Button variant="secondary" onPress={() => onNavigate('/')}>
                    Back to Overview
                  </Button>
                </>
              }
            />
          ) : (
            <StateScreen
              icon="loader"
              tone="neutral"
              title="Loading Rondo Studio…"
              message="Preparing the Orchestrator workbench, the visual builder, and the offline JD Edwards EnterpriseOne sandbox."
            />
          )}
        </main>
      </div>
    )
  }
}

const fallbackShell = css({
  minHeight: '100dvh',
  display: 'flex',
  flexDirection: 'column',
  background: color.page,
  color: color.text,
  fontFamily: font.family,
  fontSize: density.bodyFontSize,
  '& *, & *::before, & *::after': { boxSizing: 'border-box' },
})

const fallbackMain = css({
  flex: '1 1 auto',
  display: 'grid',
  placeItems: 'center',
  padding: '24px',
})
