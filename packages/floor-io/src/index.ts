export {
  createAudioHapticFeedback,
  createOperatorFeedback,
  DEFAULT_ERROR_VIBRATION_PATTERN,
} from './feedback.ts'
export type {
  AudioHapticFeedbackOptions,
  AudioModuleLike,
  AudioPlayerLike,
  DisposableOperatorFeedback,
  HapticsModuleLike,
  OperatorFeedbackChannel,
  OperatorFeedbackOptions,
} from './feedback.ts'
export { SILENT_OPERATOR_FEEDBACK } from './ports.ts'
export type {
  OperatorFeedback,
  OperatorFeedbackKind,
  ScannerDriver,
  ScannerDriverKind,
  ScannerEvent,
  ScanSymbology,
} from './ports.ts'
export {
  formatQuantity,
  parseQuantity,
  parseQuantityWithRule,
  positiveQuantityMessage,
} from './quantity.ts'
export type { QuantityResult, QuantityRule, QuantityRuleResult } from './quantity.ts'
export {
  classifyScannedBarcode,
  evaluateScanSubmission,
  normalizeScannedBarcode,
  parseGs1Barcode,
  SCAN_PATTERN_MAX_CHARS,
  validateScanRulePattern,
} from './scan.ts'
export type {
  Gs1ParsedBarcode,
  ScanClassification,
  ScanNormalizationResult,
  ScanNormalizationStep,
  ScanNormalizationTrace,
  ScanRule,
  ScanSubmission,
} from './scan.ts'
