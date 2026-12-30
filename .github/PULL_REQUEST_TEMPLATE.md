## What changed and why

<!-- One or two sentences. Link the issue or plan item. -->

## If this fixes a defect (R10.6)

- [ ] The defect class is named here, not just this instance:
- [ ] A mechanical guard for the whole class is added or extended (a test, a lint rule or a `scripts/architecture.test.ts` check), at:
- [ ] The guard failed before the fix, and its output is in this description.

If this fixes no defect, write "No defect" and leave these unticked.

## Checks

- [ ] `pnpm run verify` passes on the final commit.
- [ ] No check, assertion, budget or ratchet was weakened, or the reason is given above.
