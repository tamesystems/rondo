import { createRoot } from 'remix/component'

import { assert, describeError } from '@tamesystems/rondo-host'
import { configureRenderFailure, showRenderFailure } from '@tamesystems/rondo-ui'

import { RondoWebApp } from './App.tsx'

configureRenderFailure({
  id: 'rondo-web-render-failure',
  label: 'Rondo',
  message: 'Rondo hit an error. Reload the page.',
})

try {
  const container = document.getElementById('rondo-web')
  assert(container !== null, 'the page has an app container')
  const root = createRoot(container)
  let failed = false
  root.addEventListener('error', (event) => {
    failed = true
    console.error('Rondo web error:', describeError(event.error))
    showRenderFailure()
  })
  root.render(<RondoWebApp />)
  root.flush()
  if (!failed) {
    document.getElementById('rondo-web-boot')?.remove()
  }
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) {
      root.dispose()
    }
  })
} catch (error: unknown) {
  console.error('Rondo web: could not start.', describeError(error))
  showRenderFailure()
}
