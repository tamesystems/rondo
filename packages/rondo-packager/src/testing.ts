// Test-only entry point for `@tamesystems/rondo-packager/testing`.
// Re-exports the headless Chrome and interactive E1 Shell harness helpers without exposing
// `@tamesystems/jde-classic-page/testing` from the production package barrel.

export {
  captureInHeadlessE1Shell,
  renderReviewGallery,
  type CapturedStep,
  type HeadlessCaptureOptions,
  type ReviewGalleryOptions,
} from './e1-capture.ts'
export {
  findChrome,
  renderInteractiveE1Shell,
  runInHeadlessE1Shell,
  serveStaticDist,
  startInteractiveE1Shell,
  type HeadlessSmokeOptions,
  type InteractiveShellOptions,
  type InteractiveShellServerOptions,
} from './e1-shell.ts'
