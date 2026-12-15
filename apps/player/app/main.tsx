import { createRoot } from 'remix/component'

import { assert, describeError } from '@tamesystems/rondo-host'
import { configureRenderFailure, showRenderFailure } from '@tamesystems/rondo-ui'

import { StackPlayerApp } from './player/App.tsx'
import { readPlayerTrustConfiguration } from './player/trust.ts'

configureRenderFailure({
  id: 'player-render-failure',
  label: 'Rondo Player',
  message: 'Rondo Player hit an error. Reload the page.',
})

try {
  const container = document.getElementById('player')
  assert(container !== null, 'the page has an app container')
  const root = createRoot(container)
  let failed = false
  root.addEventListener('error', (event) => {
    failed = true
    console.error('Rondo Player error:', describeError(event.error))
    showRenderFailure()
  })
  const trust = readPlayerTrustConfiguration()
  root.render(
    <StackPlayerApp verifyOptions={trust.verifyOptions} trustConfigurationError={trust.error} />,
  )
  root.flush()
  if (!failed) {
    document.getElementById('player-boot')?.remove()
  }
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) {
      root.dispose()
    }
  })
} catch (error: unknown) {
  console.error('Rondo Player: could not start.', describeError(error))
  showRenderFailure()
}
