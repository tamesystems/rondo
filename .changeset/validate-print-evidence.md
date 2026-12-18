---
'@tamesystems/floor-io': patch
---

Clarify the label printer contract. A malformed receipt leaves the job unconfirmed, and a native bridge must explicitly report both flags as false to establish that the job was never sent.
