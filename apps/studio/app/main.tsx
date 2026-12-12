import { createRoot } from 'remix/component'

import { assert, describeError } from '@tamesystems/rondo-host'
import { configureRenderFailure, showRenderFailure } from '@tamesystems/rondo-ui'

import { StacksWorkbenchApp } from './stacks/App.tsx'

configureRenderFailure({
  id: 'stacks-render-failure',
  label: 'Rondo Studio',
  message: 'Rondo Studio hit an error. Reload the page.',
})

try {
  const container = document.getElementById('stacks')
  assert(container !== null, 'the page has an app container')
  const root = createRoot(container)
  let failed = false
  root.addEventListener('error', (event) => {
    failed = true
    console.error('Rondo Studio error:', describeError(event.error))
    showRenderFailure()
  })
  root.render(<StacksWorkbenchApp />)
  root.flush()
  if (!failed) {
    document.getElementById('stacks-boot')?.remove()
  }
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) {
      root.dispose()
    }
  })
} catch (error: unknown) {
  console.error('Rondo Studio: could not start.', describeError(error))
  showRenderFailure()
}
