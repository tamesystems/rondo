import { describeError } from '@tamesystems/rondo-host'

export interface RenderFailureConfig {
  readonly id: string
  readonly label: string
  readonly message: string
}

let failureConfig: RenderFailureConfig = {
  id: 'e1-page-render-failure',
  label: 'EnterpriseOne page',
  message: 'The page hit an error. Reload the page.',
}

/** Customizes the fallback alert inserted if the component runtime cannot render. */
export function configureRenderFailure(next: RenderFailureConfig): void {
  failureConfig = next
}

/** The app can't render this itself, and a blank or frozen page must not pass for a working one. */
export function showRenderFailure(): void {
  if (document.getElementById(failureConfig.id)) {
    return
  }
  const alert = document.createElement('p')
  alert.id = failureConfig.id
  alert.setAttribute('role', 'alert')
  alert.textContent = failureConfig.message
  document.body.prepend(alert)
}

/** Asks for a render nobody awaits, giving its failure an owner. */
export function requestRender(handle: { update(): Promise<unknown> }): void {
  handle.update().catch((error: unknown) => {
    console.error(`${failureConfig.label}: the page could not update.`, describeError(error))
    showRenderFailure()
  })
}

/** Measure the latest size once per frame, outside ResizeObserver's layout delivery loop. */
export function observeResize(node: Element, signal: AbortSignal, measure: () => void): void {
  if (typeof ResizeObserver !== 'function' || signal.aborted) {
    return
  }
  let frame: number | undefined
  const observer = new ResizeObserver(() => {
    if (frame === undefined && !signal.aborted) {
      frame = requestAnimationFrame(() => {
        frame = undefined
        measure()
      })
    }
  })
  observer.observe(node)
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
      }
    },
    { once: true },
  )
}
