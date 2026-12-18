---
'@tamesystems/floor-io': patch
---

Reject malformed scale weights, non-boolean stability flags and readings whose gross, tare and net disagree at four decimal places. Derive missing gross from net plus tare and reject readings that overflow during rounding. Invalid stored readings require recapture.
