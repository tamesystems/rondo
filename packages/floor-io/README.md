# `@tamesystems/floor-io`

Zero-dependency, ERP-agnostic shop-floor I/O ports and pure industrial codecs for barcode scanners, GS1-128 / GS1 DataMatrix barcodes, quantities and units of measure, Zebra ZPL label printing, UHF RFID batches, weigh scales, freehand signature PNG encoding, and WGS84 geofences.

Runs identically in browsers, Node.js, and React Native / Hermes (`ES2022` only — zero runtime dependencies, zero DOM globals, zero Node built-ins).

## Entry points

- `@tamesystems/floor-io` — core ports (`ScannerDriver`, `ScannerEvent`, `ScanSymbology`, `OperatorFeedback`, `OperatorFeedbackKind`, `SILENT_OPERATOR_FEEDBACK`), scan submission & generic rule classification (`evaluateScanSubmission`, `validateScanRulePattern`, `classifyScannedBarcode`), GS1 Application Identifier parsing (`parseGs1Barcode`), and strict quantity/UoM parsing & formatting (`parseQuantity`, `formatQuantity`, `positiveQuantityMessage`).
- `@tamesystems/floor-io/zpl` — Zebra ZPL template rendering with control-character sanitization and copy clamping (`sanitizeZplValue`, `clampLabelCopies`, `renderZplLabel`, `LabelPrintRequest`, `LabelPrinterDriver`).
- `@tamesystems/floor-io/rfid` — UHF RFID EPC normalization, burst parsing, and filtered/deduplicated batch merging (`normalizeRfidEpc`, `parseRfidBurstInput`, `readRfidBatchState`, `mergeRfidBatch`, `RfidReaderDriver`).
- `@tamesystems/floor-io/scale` — serial/Bluetooth weigh scale packet parsing, stability/unit/bound validation, and operator summaries (`isScaleWeightUnit`, `parseScaleWeightValue`, `validateScaleWeightReading`, `formatScaleWeightSummary`, `ScaleDriver`).
- `@tamesystems/floor-io/signature` — pure ES2022 freehand ink stroke rasterizer and 8-bit grayscale PNG encoder (`encodeSignatureRasterPng`).
- `@tamesystems/floor-io/geo` — WGS84 coordinate parsing, Haversine distance, and circular geofence evaluation (`haversineDistanceMeters`, `evaluateGeofence`, `parseLocationValue`, `formatLocationSummary`).

## Quick example

```ts
import {
  classifyScannedBarcode,
  formatQuantity,
  parseGs1Barcode,
  parseQuantity,
} from '@tamesystems/floor-io'
import { renderZplLabel } from '@tamesystems/floor-io/zpl'

const gs1 = parseGs1Barcode('(01)00614141999996(10)LOT42(17)271231(37)24')
const qty = parseQuantity(gs1?.quantity ?? '', 2)
const labelQty = qty.kind === 'valid' ? formatQuantity(qty.value, 'EA') : ''

const routed = classifyScannedBarcode('LOC-A01-04', [
  { id: 'location', label: 'Location', prefix: 'LOC-', stripPrefix: true },
])

const zpl = renderZplLabel(
  '^XA^FO40,40^FD{{lot}} / {{qty}}^FS^XZ',
  { lot: gs1?.lot, qty: labelQty, location: routed.value },
  2,
)
```

## ZPL label preparation

Use `prepareZplLabel(template, values, copies)` to get the rendered ZPL and effective copy count together. A literal `^PQ` quantity takes precedence and must be from 1 through 50. Without a literal quantity, requested numeric copies are rounded down and clamped to that range. Preparation returns an `error` for an out-of-range literal or unsupported input. The string-only `renderZplLabel` helper throws a RangeError for these preparation errors.

Record lookup uses own properties and canonical array indices such as `items.0.name`. Missing paths, empty segments, inherited properties, and noncanonical array indices such as `01` render as an empty string. Printable Unicode is preserved. Runs of carriage returns, line feeds, and tabs become a space. Substitutions remove all remaining Unicode control characters, including the barcode group separator, DEL and C1 controls, along with the ZPL command prefixes `^` and `~`.

Use trusted templates with the standard ZPL command prefixes and place placeholders in plain field data. Preparation rejects `^FH` anywhere in the assembled label, including forms with a custom hex marker. This keeps values such as `LOT_5E` literal. Standalone `sanitizeZplValue` also preserves those underscores, so use it only with hex decoding off.

Null and undefined fields render as blank. Strings, numbers, booleans and JSON-serializable records and arrays are supported. Standalone `sanitizeZplValue` returns an empty string for unsupported values, including BigInt, symbols and cyclic data. Standalone `clampLabelCopies` returns one for unsupported copy inputs.

## Scan rule patterns

`validateScanRulePattern` rejects repeated groups containing alternation or variable-length quantifiers, even through nested groups. Use a character class for single-character alternatives or separate scan rules for different formats. Classification skips rejected patterns before matching a scan.
