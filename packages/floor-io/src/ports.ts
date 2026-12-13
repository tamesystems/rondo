// Platform-neutral shop-floor I/O port contracts for barcode scanners and operator feedback.

/**
 * Transport mechanism behind a `ScannerDriver`.
 * @public
 */
export type ScannerDriverKind = 'keyboard-wedge' | 'zebra-datawedge' | 'honeywell-intent' | 'camera'

/**
 * Barcode symbology identifier reported by hardware or camera decoders.
 * @public
 */
export type ScanSymbology =
  | 'code128'
  | 'gs1-128'
  | 'code39'
  | 'ean13'
  | 'ean8'
  | 'upca'
  | 'upce'
  | 'itf14'
  | 'datamatrix'
  | 'qr'
  | 'pdf417'
  | 'aztec'
  | (string & {})

/**
 * Normalized barcode event emitted by a `ScannerDriver`.
 * @public
 */
export interface ScannerEvent {
  readonly barcode: string
  readonly source: ScannerDriverKind
  readonly symbology?: ScanSymbology | undefined
}

/**
 * Platform-neutral barcode scanner driver port.
 * @public
 */
export interface ScannerDriver {
  readonly kind: ScannerDriverKind
  /** True when the hardware scanner suppresses the on-screen keyboard by default. */
  readonly scannerMode: boolean
  readonly subscribe: (listener: (event: ScannerEvent) => void) => () => void
  /** Injects a barcode scan (used by camera fallback or tests). */
  readonly emit: (barcode: string, symbology?: ScanSymbology) => void
  readonly dispose: () => void
}

/**
 * Semantic category of audible or haptic feedback delivered to an operator.
 * @public
 */
export type OperatorFeedbackKind = 'error' | 'success'

/**
 * Platform-neutral port for audible and haptic operator feedback.
 * @public
 */
export interface OperatorFeedback {
  readonly notify: (kind: OperatorFeedbackKind) => void
  /** Optional text-to-speech readback for eyes-free warehouse picking. */
  readonly speak?: ((text: string) => void) | undefined
}

/**
 * Silent no-op `OperatorFeedback` implementation for headless environments and tests.
 * @public
 */
export const SILENT_OPERATOR_FEEDBACK: OperatorFeedback = {
  notify: (): void => {},
}
