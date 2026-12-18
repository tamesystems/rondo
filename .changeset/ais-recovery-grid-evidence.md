---
'@tamesystems/jde-ais': patch
---

Recovery reads now require valid grid descriptors and read operations. Ambiguous grids, malformed rows and invalid matcher results yield an unknown verdict. Matchers can return `{ matched: 'inconclusive' }` when identifying fields are missing.
