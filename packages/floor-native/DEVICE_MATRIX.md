# `@tamesystems/floor-native` Physical Hardware Device Matrix (Wave 2 Gate)

> **Release status:** `0.1.0-alpha.0` (`private: true`, **pre-release / gated**).
>
> `@tamesystems/floor-native` MUST remain `private: true` (and excluded from the `@tamesystems/jde` umbrella) until **both** Wave 2 exit gates pass:
>
> 1. Every required physical device row below is verified on real hardware and signed off.
> 2. At least **two independent React Native apps** adopt the `@tamesystems/floor-io` `ScannerDriver` / `LabelPrinterDriver` ports through `@tamesystems/floor-native`.

## Hardware Acceptance Checklist

### Barcode Scanners & Optional Accessories

| Device Family                              | Transport / Intent Profile                                                                                                                         | Verified Capabilities                                                                                                                                                                                      | Sign-Off Status                          |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **Zebra TC52 / TC58** (Android 11–14)      | DataWedge dedicated Intent (`com.tamesystems.floor.action.SCAN`), keystroke wedge disabled (`RESULT_ACTION` reserved for API receipts only)        | Confirm correlated DataWedge profile results, unsupported action refusal and absent-device timeout, 1D/GS1-128/2D symbology extraction, focus-free background scans, rapid burst scans, screen lock/resume | `[ ] Pending physical device acceptance` |
| **Honeywell CT45 / CT60** (Android 11–14)  | Honeywell `ACTION_CLAIM_SCANNER` / `ACTION_RELEASE_SCANNER` + Scan-to-Intent (`com.honeywell.decode.intent.action.SCAN`) & keyboard wedge fallback | Intent payload extraction (`data`, `codeId`), GS1 FNC1 preservation, claim/release lifecycle on pause/resume, keyboard-wedge fallback parity                                                               | `[ ] Pending physical device acceptance` |
| **UHF RFID Sleds (De-scoped in baseline)** | External native `E1RfidReader` bridge (`com.zebra.rfid.ACTION_READ`)                                                                               | **De-scoped from baseline Android player** until Zebra RFID3 / Honeywell RFID native SDK module is bundled (`isNativeRfidReaderAvailable()` returns `false` honestly).                                     | `[ ] De-scoped / optional sled SDK`      |

### Thermal ZPL Label Printers

| Device Family                                    | Transport                                                                                 | Verified Capabilities                                                                                                                                                                                                            | Sign-Off Status                          |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **Zebra ZQ521** (Mobile belt printer)            | Android Bluetooth SPP (`BLUETOOTH_CONNECT` runtime permission on Android 12+) and iOS MFi | Discover, select and send to a MAC, case-sensitive serial or connection ID. Verify Link-OS `~HS` Host Status acknowledgement, short-write continuation and interrupted handoff, multi-copy `^PQ`, out-of-media / lid-open faults | `[ ] Pending physical device acceptance` |
| **Zebra ZD621** (Desktop / pack-station printer) | Raw TCP Socket (`:9100`) & Bluetooth SPP                                                  | Android TCP blocked-write deadline, Zebra `~HS` ready vs faulted/timeout (`uncertain`) distinction, ZPL injection sanitization end-to-end, label alignment, reconnect after sleep                                                | `[ ] Pending physical device acceptance` |

### Camera Scan, Offline Photo Outbox & Audio/Voice

| Device Family                              | Transport                                                                           | Verified Capabilities                                                                                                                                                                                                                           | Sign-Off Status                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **iOS Camera (iPhone / iPad)**             | Camera viewfinder barcode scan & adaptive JPEG photo capture                        | Industrial 1D/2D symbology decode, duplicate-frame debounce window, permission denied recovery, EXIF-free bounded JPEG resize/compression under 1.5 MB, Xcode-linked `E1Enterprise` bridge                                                      | `[ ] Pending physical device acceptance` |
| **Android Camera Fallback & Photo Outbox** | Camera viewfinder barcode scan, `expo-file-system` SHA-256 content-addressed outbox | Torch toggle, duplicate-frame suppression, low-light barcode focus, bounded JPEG upload size, offline queue drain & SHA-256 verification on reconnect. Voice readback (`expo-speech`) is optional and reports unavailable honestly when absent. | `[ ] Pending physical device acceptance` |

## Android SQLite Durability Qualification Protocol (M2 / GC-6.2)

`createExpoSqliteJournalStore` uses a single serialized writer connection with explicit `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`, verifies `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = FULL (2)`, `PRAGMA busy_timeout`, and optional Apple `PRAGMA fullfsync = ON`, and poisons/re-checks `PRAGMA quick_check` on ambiguous I/O failures.

`expo-sqlite` remains `durability: 'best-effort'` (and Android defaults to read-only unless MDM sets `allowUnqualifiedWrites: true`) until all 4 qualification stages pass and are signed off here:

1. `[x]` **Stage 1 — CI Configuration & Fault Injection:** Single-writer `BEGIN IMMEDIATE` PRAGMA verification, `PRAGMA quick_check` corruption gate, and CAS conformance tests pass in CI (`packages/durable-effects/src/expo-sqlite.test.ts`).
2. `[ ]` **Stage 2 — Android Emulator Process-Kill Regression:** Automated `adb shell am force-stop` mid-transaction kill tests confirm zero lost committed checkpoints and zero torn rows across 100 iterations.
3. `[ ]` **Stage 3 — `dm-log-writes` Power-Loss Replay:** Linux `dm-log-writes` crash-replay tests confirm WAL+FULL durability across every FUA/flush barrier.
4. `[ ]` **Stage 4 — Physical Zebra TC52 / Honeywell CT45 Battery-Pull Matrix:** 200–500 physical battery-pull / hard-reboot trials during active checkpoint commits confirm zero acknowledged-but-lost claims and clean `PRAGMA quick_check` recovery on reboot.

## Consumer Adoption Gate

- [x] **Consumer 1:** Rondo Android Handheld Player (`apps/player-android`) delegates scanner, RFID, weigh scale, ZPL printer, and photo capture drivers to `@tamesystems/floor-native`.
- [ ] **Consumer 2:** Second independent React Native application adopts `ScannerDriver` and `LabelPrinterDriver` via `@tamesystems/floor-native` (`Pending Wave 2 sign-off`).

## Promotion Procedure

Once every checklist row above is checked with device OS version, firmware build, date, and operator sign-off:

1. Remove `"private": true` from `packages/floor-native/package.json`.
2. Add API Extractor `.api.md` baseline and packed-tarball smoke checks.
3. Publish `0.1.0` via Changesets.
