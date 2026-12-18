# `@tamesystems/floor-native`

> **Status:** Wave 2 pre-release (`0.1.0-alpha.0`, `private: true`).
> Gated on completing the physical hardware acceptance checklist in [DEVICE_MATRIX.md](./DEVICE_MATRIX.md) and a second React Native app adopting the driver ports.

Pure ES2022 React Native hardware bridge adapters implementing `@tamesystems/floor-io` ports for rugged warehouse and plant handhelds:

- **Barcode scanners (`ScannerDriver`):** Zebra DataWedge Intent (`createZebraDataWedgeDriver`, `provisionZebraDataWedgeProfile`), Honeywell Scan-to-Intent (`createHoneywellIntentDriver`), keyboard-wedge (`createKeyboardWedgeDriver`), and `extractHardwareIntentBarcode`.
- **UHF RFID & Weigh Scales (`RfidReaderDriver`, `ScaleDriver`):** `createNativeRfidReaderDriver` and `createNativeWeighScaleDriver` normalizing leading-zero EPC bursts and serial/Bluetooth weight packets via `@tamesystems/floor-io/rfid` and `@tamesystems/floor-io/scale`.
- **ZPL Thermal Printers (`LabelPrinterDriver`):** `createNativeLabelPrinterDriver` (TCP raw `:9100` & Bluetooth SPP), `createMockLabelPrinterDriver`, `validatePrinterSettings`, `formatPrinterSummary`, `listPairedBluetoothPrinters`, and `resolveNativeLabelPrinterModule`. The driver sends `request.zpl` once as a fully rendered job, including its copy quantity.
- **Camera Scan & Bounded Photo Capture (`PhotoCaptureDriver`, `CameraScanBridge`):** `createCameraScanBridge` (debounced viewfinder barcode scanner) and `createPhotoCaptureDriver` (aspect-ratio-preserving downscale + adaptive JPEG quality step-down).

## Architecture

`@tamesystems/floor-native` has **zero** JD Edwards, Rondo, or Remix dependencies. Native React Native emitters (`DeviceEventEmitter`), `NativeModules`, and Expo camera/manipulator adapters are dependency-injected at the app boundary so:

- All adapters compile cleanly under `lib: ["ES2022"]`, `types: []`, and `isolatedDeclarations: true`.
- Unit tests run directly in Node/Vitest without mocking React Native internals.
- Apps retain ownership of native module naming, MDM/kiosk policy, and operator copy.

## Quick example

```ts
import { DeviceEventEmitter, NativeModules } from 'react-native'
import {
  createNativeLabelPrinterDriver,
  createZebraDataWedgeDriver,
  resolveNativeLabelPrinterModule,
} from '@tamesystems/floor-native'

const scanner = createZebraDataWedgeDriver({ eventEmitter: DeviceEventEmitter })
const unsubscribe = scanner.subscribe((event) => {
  console.error(event.barcode, event.symbology)
})

const printer = createNativeLabelPrinterDriver(
  () => ({ transport: 'tcp', host: '192.168.10.55', port: 9100 }),
  {
    getNativeModule: () =>
      resolveNativeLabelPrinterModule((NativeModules as Record<string, unknown>).E1LabelPrinter),
  },
)

unsubscribe()
scanner.dispose()
```
