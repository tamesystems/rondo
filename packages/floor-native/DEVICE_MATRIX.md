# `@tamesystems/floor-native` Physical Hardware Device Matrix (Wave 2 Gate)

> **Release status:** `0.1.0-alpha.0` (`private: true`, **pre-release / gated**).
>
> `@tamesystems/floor-native` MUST remain `private: true` (and excluded from the `@tamesystems/jde` umbrella) until **both** Wave 2 exit gates pass:
>
> 1. Every required physical device row below is verified on real hardware and signed off.
> 2. At least **two independent React Native apps** adopt the `@tamesystems/floor-io` `ScannerDriver` / `LabelPrinterDriver` ports through `@tamesystems/floor-native`.

## Hardware Acceptance Checklist

### Barcode Scanners & UHF RFID

| Device Family                             | Transport / Intent Profile                                                                     | Verified Capabilities                                                                                                                                                                                      | Sign-Off Status                          |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **Zebra TC52 / TC58** (Android 11–14)     | DataWedge Intent (`com.symbol.datawedge.api.RESULT_ACTION`), keystroke wedge disabled          | Confirm correlated DataWedge profile results, unsupported action refusal and absent-device timeout, 1D/GS1-128/2D symbology extraction, focus-free background scans, rapid burst scans, screen lock/resume | `[ ] Pending physical device acceptance` |
| **Honeywell CT45 / CT60** (Android 11–14) | Honeywell Scan-to-Intent (`com.honeywell.decode.intent.action.SCAN`) & keyboard wedge fallback | Intent payload extraction (`data`, `EDIT_DATA`, `codeId`), GS1 FNC1 preservation, keyboard-wedge fallback parity                                                                                           | `[ ] Pending physical device acceptance` |
| **Zebra RFD40 / RFD8500** (UHF RFID sled) | Native RFID burst broadcast (`com.zebra.rfid.ACTION_READ`)                                     | Leading-zero EPC preservation, RSSI filtering, high-density burst deduplication, sled disconnect/reconnect                                                                                                 | `[ ] Pending physical device acceptance` |

### Thermal ZPL Label Printers

| Device Family                                    | Transport                                | Verified Capabilities                                                                                                                                                                                               | Sign-Off Status                          |
| ------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **Zebra ZQ521** (Mobile belt printer)            | Android Bluetooth SPP and iOS MFi        | Discover, select and send to a MAC, case-sensitive serial or connection ID. Verify short-write continuation and interrupted handoff, raw ZPL transmission, multi-copy `^PQ`, out-of-media / lid-open error handling | `[ ] Pending physical device acceptance` |
| **Zebra ZD621** (Desktop / pack-station printer) | Raw TCP Socket (`:9100`) & Bluetooth SPP | Android TCP blocked-write deadline, uncertain outcome and next queued job, ZPL injection sanitization end-to-end, label alignment, reconnect after sleep                                                            | `[ ] Pending physical device acceptance` |

### Camera Scan & Photo Capture

| Device Family                                              | Transport                                                    | Verified Capabilities                                                                                                                                  | Sign-Off Status                          |
| ---------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| **iOS Camera (iPhone / iPad)**                             | Camera viewfinder barcode scan & adaptive JPEG photo capture | Industrial 1D/2D symbology decode, duplicate-frame debounce window, permission denied recovery, EXIF-free bounded JPEG resize/compression under 1.5 MB | `[ ] Pending physical device acceptance` |
| **Android Camera Fallback** (Zebra / Honeywell / Consumer) | Camera viewfinder barcode scan & adaptive JPEG photo capture | Torch toggle, duplicate-frame suppression, low-light barcode focus, bounded JPEG upload size                                                           | `[ ] Pending physical device acceptance` |

## Consumer Adoption Gate

- [x] **Consumer 1:** Rondo Android Handheld Player (`apps/player-android`) delegates scanner, RFID, weigh scale, ZPL printer, and photo capture drivers to `@tamesystems/floor-native`.
- [ ] **Consumer 2:** Second independent React Native application adopts `ScannerDriver` and `LabelPrinterDriver` via `@tamesystems/floor-native` (`Pending Wave 2 sign-off`).

## Promotion Procedure

Once every checklist row above is checked with device OS version, firmware build, date, and operator sign-off:

1. Remove `"private": true` from `packages/floor-native/package.json`.
2. Add API Extractor `.api.md` baseline and packed-tarball smoke checks.
3. Publish `0.1.0` via Changesets.
