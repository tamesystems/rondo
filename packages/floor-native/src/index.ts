// Root entrypoint for @tamesystems/floor-native (Wave 2 gated pre-release).
// Pure ES2022 React Native hardware bridge adapters implementing @tamesystems/floor-io ports.

export type {
  ScannerDriver,
  ScannerDriverKind,
  ScannerEvent,
  ScanSymbology,
} from '@tamesystems/floor-io'
export type {
  RfidReaderDriver,
  RfidReaderDriverKind,
  RfidTagReading,
} from '@tamesystems/floor-io/rfid'
export type {
  ScaleDriver,
  ScaleDriverKind,
  ScaleWeightReading,
  ScaleWeightUnit,
} from '@tamesystems/floor-io/scale'
export type {
  LabelPrinterDriver,
  LabelPrintReceipt,
  LabelPrintRequest,
} from '@tamesystems/floor-io/zpl'

export {
  computeBoundedPhotoResize,
  createCameraScanBridge,
  createPhotoCaptureDriver,
  decodeBase64ToBytes,
  DEFAULT_PHOTO_MAX_BYTES,
  DEFAULT_PHOTO_MAX_DIMENSION,
  INDUSTRIAL_BARCODE_TYPES,
  normalizePhotoFilename,
} from './camera.ts'
export type {
  CameraScanBridge,
  CameraScanBridgeOptions,
  CapturedPhotoFile,
  CompressedImageResult,
  PhotoCaptureAdapters,
  PhotoCaptureDriver,
  PhotoCaptureDriverOptions,
  PhotoResizeTarget,
  PickedImageAsset,
} from './camera.ts'

export {
  createMockLabelPrinterDriver,
  createNativeLabelPrinterDriver,
  DEFAULT_TEST_LABEL_ZPL,
  DEFAULT_ZPL_TCP_PORT,
  DEFAULT_ZPL_TCP_TIMEOUT_MS,
  formatPrinterSummary,
  listPairedBluetoothPrinters,
  parseZebraHostStatusReply,
  resolveNativeLabelPrinterModule,
  validatePrinterSettings,
} from './printer.ts'
export type {
  LabelPrinterSettings,
  LabelPrinterTransport,
  MockLabelPrinterDriver,
  MockLabelPrinterDriverOptions,
  NativeLabelPrinterDriverOptions,
  NativeLabelPrinterModule,
  NativeLabelPrinterSendResult,
  PairedBluetoothPrinter,
  ZebraHostStatusVerdict,
} from './printer.ts'

export {
  createHoneywellIntentDriver,
  createKeyboardWedgeDriver,
  createNativeRfidReaderDriver,
  createNativeScannerDriver,
  createNativeWeighScaleDriver,
  createZebraDataWedgeDriver,
  DEFAULT_HONEYWELL_SCAN_ACTION,
  DEFAULT_SCALE_WEIGHT_EVENT,
  DEFAULT_ZEBRA_DATAWEDGE_ACTION,
  DEFAULT_ZEBRA_RFID_ACTION,
  extractHardwareIntentBarcode,
  provisionZebraDataWedgeProfile,
} from './scanner.ts'
export type {
  HardwareScannerNativeModule,
  NativeEventEmitterLike,
  NativeEventSubscription,
  ProvisionZebraDataWedgeOptions,
  RfidReaderDriverOptions,
  ScaleDriverOptions,
  ScannerDriverOptions,
} from './scanner.ts'
