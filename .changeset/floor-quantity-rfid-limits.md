---
'@tamesystems/floor-io': minor
---

Quantity parsing returns an invalid result with a message when the number would change at the requested decimal resolution or on display.

RFID capture rounds fractional limits down and caps them at 2,000 tags. Missing, non-finite and sub-one limits use the 250-tag default. Restored batches above capacity retain their tags, set `overCapacity` and admit no new readings. Deduplication also applies to normalized restored tags when enabled. An RSSI threshold rejects non-finite signal values and continues to accept readings without signal data.
