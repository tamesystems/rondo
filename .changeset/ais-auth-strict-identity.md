---
'@tamesystems/jde-ais': minor
'@tamesystems/jde': minor
---

Add opt-in `identityPolicy: 'strict'` verification to `createAisTokenAuthClient` and `parseAisTokenSession`, enforce fail-closed validation of environment and role configuration inputs, and support `expectedEnvironment`/`expectedRole` binding with trimmed restored session fields.
