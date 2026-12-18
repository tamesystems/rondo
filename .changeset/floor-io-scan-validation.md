---
'@tamesystems/floor-io': patch
---

GS1 scans now require complete, supported fields with valid lengths, characters and calendar dates. A day of 00 resolves to the last day of the month. Lot and serial values retain literal parentheses. Case-insensitive scan rules strip the matched source characters, and accumulation suffixes match the original input buffer.
