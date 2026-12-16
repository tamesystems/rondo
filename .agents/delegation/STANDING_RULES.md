## Standing rules

These rules apply to every delegated task. Each exists because breaking it cost a rework round (docs/verifiability/defect-ledger.jsonl). `pnpm run gate:delegate` checks most of them mechanically, and only the orchestrator can waive a finding.

1. **Check the brief before you code.** If an acceptance test, instruction or plan step looks wrong, contradicts another, or conflicts with these rules, stop and report it instead of following it.
2. **No legacy code.** Nothing is in production. Delete old paths instead of keeping them beside new ones, and move their tests to the new code, keeping every check they make. No back-compat shims, aliases, deprecated names or "legacy" branches.
3. **Build only what the brief asks.** Add no production features, events, globals, URL switches or test hooks to make a test pass. Test helpers live in test files.
4. **Failures reach the user.** No empty or comment-only `catch`. No fallback that hides a failure, and no default to live or production. Safety options (revision, approval, signature, mode, verify) are required, never optional.
5. **Test first, against the product.** Before fixing, write a test that fails because of the product bug, not because of a missing fixture or a wrong import, and include that failure in your report. Tests must be able to fail: check behaviour, not structure.
6. **Never weaken a check.** Add no `.skip`, `.only`, `.todo`, lint or type suppressions. Delete no assertions or test files. Remove no lines from architecture tests, lint config or gate scripts. Never change the brief's locked tests; if one looks wrong, stop and report it. One exception: when your task deletes the code a mutant in `scripts/mutants.ts` targets, delete that mutant entry in the same commit and name it in your report. The gate flags it for the orchestrator to confirm.
7. **Evidence is the orchestrator's.** You may add tests to `docs/verifiability/guarantee-evidence.json`. Never remove or reword a gap, change `maxGaps`, raise a mutation ceiling, add a kernel that allows crashes or survivors, or grow the effect gateway allowlist. If you believe a gap is closed, say so in your report.
8. **Stay small and in scope.** Keep production changes under about 400 lines; if the task needs more, stop and say how to split it. Do not fix failures outside your task, even ones that block you. Report them with the command and output.
9. **Finish before you stop.** Never end your turn with a command still running in the background. Wait for it, or stop it and report.
10. **Gate before reporting.** Commit, then run `pnpm run gate:delegate` on the clean commit and paste its final `[delegate-gate]` line. Do not push, merge, or touch `.agents/autopilot.json`.
