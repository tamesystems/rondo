# <Task id>: <one-line goal>

## Goal

<What must be true when this is done, in one paragraph. Name the guarantee or rule (M#, E#, R#) it serves.>

## Acceptance tests

Each line is observable behaviour that a test must show failing before the change and passing after.

1. Given <state>, when <action>, then <observable result>.
2. ...

## Locked tests

Optional. Acceptance tests written before the agent starts, committed at HEAD. The agent may run them but not change them.

- <packages/.../thing.acceptance.test.ts>

## Out of scope

- <Things the agent must not change, including tempting neighbours.>
- No new production features beyond the acceptance tests.

## Files

- <Paths the agent is expected to change, plus where the relevant tests live.>

## Report

Reply with exactly these sections:

1. **Brief check:** the brief id from the last line of this brief, and anything in it you think is wrong (or "none").
2. **Red tests:** each acceptance test with the failing output from before the fix.
3. **Changes:** what changed and why, file by file.
4. **Evidence:** tests added to the evidence map, and which open gaps (by guarantee id) your tests now cover. The orchestrator decides whether a gap is done.
5. **Out-of-scope problems:** failures or bugs you saw but did not fix.
6. **Gate:** the final `[delegate-gate]` line and the commit SHA.

<!-- standing-rules -->
