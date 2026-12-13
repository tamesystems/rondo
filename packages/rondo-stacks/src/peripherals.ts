import {
  mergeRfidBatch,
  normalizeRfidEpc,
  parseRfidBurstInput,
  readRfidBatchState,
  type RfidBatchOptions,
  type RfidTagReading,
} from '@tamesystems/floor-io/rfid'
import {
  formatScaleWeightSummary,
  isScaleWeightUnit,
  parseScaleWeightValue,
  validateScaleWeightReading,
  type ScaleValidationResult,
  type ScaleWeightBounds,
  type ScaleWeightReading,
  type ScaleWeightUnit,
} from '@tamesystems/floor-io/scale'

// Pure, zero-dependency shop-floor peripheral parsers & validators (Phase 19):
// - UHF RFID multi-EPC bulk capture (Zebra RFD40 / RFD8500 / Honeywell IH25)
// - Bluetooth / serial weigh scale capture with tare, gross/net weight, unit & stability checks.
// Pure codecs live in `@tamesystems/floor-io/rfid` and `@tamesystems/floor-io/scale`.

export type RfidBatchFieldSpec = RfidBatchOptions
export type ScaleWeightFieldSpec = ScaleWeightBounds

export {
  formatScaleWeightSummary,
  isScaleWeightUnit,
  mergeRfidBatch,
  normalizeRfidEpc,
  parseRfidBurstInput,
  parseScaleWeightValue,
  readRfidBatchState,
  validateScaleWeightReading,
  type RfidTagReading,
  type ScaleValidationResult,
  type ScaleWeightReading,
  type ScaleWeightUnit,
}
