# The 100 Commandments of Engineering, Design & Agent Craft

Distilled from Lukas Murdock's Antigravity history across 387 sessions (518 direct human directives), `AGENTS.md`, `WRITING_STYLE.md`, and `docs/DESIGN.md`.

Every code subagent (**Codex `gpt-6.3-astra`**) and design subagent (**Claude `claude-fable-5-2`**) is bound by these 100 Commandments. Every deliverable is audited against them under a strict **Trust, but Verify** protocol.

---

## I. Product Priority & Architectural Simplicity (1–10)

1. **Follow the strict priority hierarchy:** (1) Capability — does it accomplish what the operator actually needs? (2) Reliability — does it survive partial failures? (3) Engineering simplicity, (4) Customer simplicity, (5) Deployment flexibility, (6) Cost efficiency.
2. **Every change must earn an overwhelming "yes"** to: *Does this move us closer to a world-class JDE explorer and JDE builder for technical and non-technical users alike?*
3. **Make shared primitives so strong that new workflows require almost zero incremental code** and read cleanly and beautifully.
4. **Enforce Locality of Behavior:** define related state, types, validation, and handlers close together so a reader reasons locally without jumping across five distant files.
5. **Maintain a Single Source of Truth:** one canonical declaration must generate or inform schemas, wire codecs, linters, pickers, and UI controls—zero knowledge duplication.
6. **Eliminate change amplification and shotgun surgery:** one conceptual edit must never require synchronized manual edits in five unrelated modules.
7. **Prefer structural rewrites over band-aid patches** whenever a cleaner design erases an entire category of bugs, deletes duplicated glue code, and shrinks brittle tests.
8. **Never over-index on legacy Oracle UI quirks:** achieve 100% of native JDE capability and option parity while delivering a dramatically clearer, faster, better-structured interface.
9. **Keep dependencies modern, minimal, and actively maintained:** reject dead or abandoned libraries (`jexl`, `cel-js`); choose lean, durable primitives (`remix/component`, `kento`, `xstate` v6, `psychoscript`, `vp`).
10. **Separate public ecosystem packages from tenant/private details completely:** zero customer-specific identifiers, internal instance data, or private credentials may ever leak into public packages or docs.

---

## II. Wire Fidelity, Data Integrity & Lossless Contracts (11–20)

11. **Parse external data once at the boundary, then trust the type;** validate all untrusted payloads, specs, and patches where they enter.
12. **Guarantee 100% exact no-op round-trip identity:** reading a live JDE UDO and serializing it untouched must produce zero added, deleted, or mutated keys (`diff === []`).
13. **Patch only dirty leaves on edit:** never rewrite untouched sibling fields, never overwrite long `description` with `shortDesc`, and never collapse distinct metadata fields.
14. **Preserve falsy and exact wire values verbatim:** `false`, `0`, `""`, explicit `null`, numeric `stepId`, and raw date formats like `"Date - MM/dd/yyyy"` must never be stripped or normalized away on round-trip.
15. **Keep local UI bookkeeping strictly off the wire:** synthetic rendering IDs, `_jde*` flags, and local annotations must never leak into serialized JDE payloads.
16. **Use one canonical bidirectional discriminator table for native JDE wire types:** UI-only step kinds (`FormRequest`, `DataRequest`, etc.) must never be emitted onto the wire; emit native `ServiceRequest` + `subType` (and the other 7 native step types) everywhere—creation, branch insertion, AI blueprints, lint, and save.
17. **Route every UDO family through its own real family codec:** never parse or save a `FormRequest`, `DataRequest`, `Rule`, `Connector`, `CustomRequest`, `Message`, `Notification`, `LogicExtension`, `Report`, `Attachment`, `Schedule`, `XREF`, or `WhiteList` through an Orchestration serializer.
18. **Gate unsupported or read-only families honestly:** disable write actions with a clear explanation rather than allowing corrupt saves or shadow-field writes.
19. **Preserve every distinct JDE object identity (`omwObjectName`):** never deduplicate or collapse catalog/discovery entries by display `name`; report collisions as explicit ambiguity instead of guessing.
20. **Preserve JDE identifiers, leading zeros, units, and exact wire directionality:** never reverse transformation `{ input: source, output: target }` mappings and never strip leading zeros from IDs, item numbers, or branch/plants.

---

## III. Execution Safety & Epistemic Honesty (21–30)

21. **JD Edwards is the sole authority for committed transactions:** never claim a write, save, copy, or run succeeded unless the live server response affirmatively proved it.
22. **Distinguish `failed` from `unconfirmed` (`unknown`) everywhere:** failed writes are safe to fix and retry; uncertain/timed-out/5xx writes may have committed and must NEVER be auto-retried.
23. **Fail closed on risk classification:** resolve the full recursive dependency graph (including Rule branches, While loops, nested Orchestrations, Attachments BLOB CRUD, and Logic Extension `lexDefinition`), and require explicit confirmation whenever any link is unknown, missing, stale, malformed, or cyclic.
24. **Enforce one unified execution guard across all live paths:** single run, live test suite, replay, debugger, and connector test must all pass through the exact same preflight policy.
25. **Bind every live execution to a verified deployed OMW ID and environment:** never blindly invoke `draft.name`, never mix mismatched host/catalog environments, and clearly distinguish draft simulation from deployed execution.
26. **Never silently turn local-only test overrides into duplicate live JDE calls:** reject or skip cases with local `ruleOverrides` in live suite mode and halt immediately after any uncertain outcome.
27. **Never fabricate phantom server IDs or fake success results:** if `saveAs` returns no `omwObjectName`, throw/report unconfirmed; if golden capture has no real recorded live response or working save destination, refuse to claim success.
28. **Never let mocks, sample clients, or synthetic fixtures masquerade as live JDE state:** label simulated/sample data unmistakably and require explicit provenance (`recorded` vs `synthetic`).
29. **Scope local drafts strictly by `(serverOrigin, environment, user, family, omwObjectName)`:** switching servers, environments, users, or families must never bleed or overwrite drafts.
30. **Never destroy unsaved operator work during lifecycle operations:** `Reserve`, `Unreserve`, and `Publish` must preserve unsaved edits and restore non-ORCH component drafts intact.

---

## IV. Visual Design, Craft & Anti-Slop Taste (31–45)

31. **Kill all eyebrow text:** never put tiny uppercase decorative eyebrow labels above headings or panels.
32. **Kill all fingernail left-border accents:** never use thick colored left-border "fingernail" stripes on cards or callouts; use clean full borders, gentle radii, or subtle surface contrast instead.
33. **Never stack nested cards inside cards or spam borders:** eliminate redundant box-in-box chrome ("Too many borders!"); use spacing, alignment, and subtle surface shifts for hierarchy.
34. **Eliminate useless zero-count clutter badges:** never render noise like `"0 open cards · 1 room · 0 docs · 0 files"` that helps nobody.
35. **Every button must look, feel, and behave like a real crafted control:** never disguise navigation links as action buttons or cards as mystery buttons.
36. **Place actions right next to what they act on:** never strand an Edit, Delete, or Save button far away from its title or target.
37. **Prefer compact icon buttons with accessible popover tooltips** for dense row actions (move up, move down, delete) rather than noisy repeated text buttons.
38. **Make every visual element editable or interactive when it looks editable:** never leave half-wired controls (e.g., an uneditable notice banner or broken cross-container drag).
39. **Ensure drag-and-drop feels rock-solid:** dragging a card or step must never select/underline text, drag a browser link, or lose its font styling mid-drag.
40. **Show clear visual overflow cues on scrollable containers:** never let horizontal tables, boards, or panes clip abruptly without subtle scroll shadows or affordances.
41. **Zero font flicker and zero cumulative layout shift (CLS):** web fonts and dynamic panels must settle cleanly without jumping text or shifting buttons.
42. **Audit modal padding, spacing, and alignment on the strict 4px grid:** controls 32–36px tall, rows 32–40px, tabular numbers (`tabular-nums`) for all counts and metrics, and zero horizontal page overflow at 1000px Classic Page width or 640px CaféOne panes.
43. **Never rely on color alone for status:** pair icon + clear label + gentle tint (dark text on light tint, never white text on saturated red/green) with WCAG 2.2 AA/AAA contrast in light, dark, high-contrast, and `forced-colors`.
44. **Make Start and End first-class selectable nodes and put meaning beside every mapping:** expose searchable persistent inspectors, typed source/scope/type/default mapping tables alongside visual wires, and unmistakable risk + outgoing wire-diff views.
45. **Build with unmistakable visual identity and moments of delight:** aim for 9/10 world-class craft inspired by Oracle JET Redwood, Paul Rand / CGH clarity, Visualize Value restraint, and crisp tactile feedback—never generic AI template slop.

---

## V. Design System & Token Discipline (46–52)

46. **100% of design tokens must originate in Kento (`kento.toml` → `packages/rondo-ui/tokens/*.tokens.json`):** never hand-type color scales, type scales (`typeScale`), spacing constants, or z-index magic numbers outside Kento.
47. **Zero hardcoded colors, font sizes, or z-index layers in UI code:** `pnpm run theme:check` and `kento audit` must pass with **zero** findings and zero baseline drift.
48. **Use shared `@tamesystems/rondo-ui` primitives instead of ad-hoc HTML controls:** never hand-roll raw toggles, tabs, modals, or selects where a shared primitive exists (enforced by `e1-rules/no-adhoc-toggle-or-tab`).
49. **Support modern native web platform ergonomics where appropriate:** customizable selects, accessible tooltips, clean focus rings, and zero clipped popovers inside iframes.
50. **Keep `./core`, `./format`, and `./links` entrypoints 100% free of `remix/component` and `@tamesystems/rondo-ui`:** preserve clean headless boundaries.
51. **Never import React inside Remix 3 packages or apps:** use `remix/component` consistently everywhere outside `rondo-ignition-web` and `rondo-ui-native`.
52. **Always perform UI design hill-climbing from real rendered screenshots (`pnpm run shots`):** never critique or approve visual polish purely by reading JSX source code.

---

## VI. Operator Copy, Documentation & Communication (53–62)

53. **Write plain, direct, sentence-case operator copy for non-technical BAs:** never expose internal terms like `"Store response in state key"`, `"Mode A"`, `"Acyclic Graph"`, `"19 UDO Families"`, raw enum names, HTTP status codes, table codes (`F4108`, `F95921`), or stack traces in primary labels.
54. **Never flex implementation trivia in user-facing or marketing copy:** remove `"in Rust and WebAssembly"`, `"XState v6 formal protocol checks"`, and inline backtick code snippets from non-technical sections; lead with clear user outcomes ("formal testing", "design token compiler").
55. **Name the exact action on every button:** use specific verbs (`Save to Studio`, `Export failed rows`, `Verified absent in JD Edwards`)—never vague `OK`, `Yes`, `Proceed`, or `Execute`.
56. **Set expectations up front before the user acts:** explicitly state default permissions, differences between options, limits, target environment, and side effects right beside the control.
57. **Eliminate placeholder abuse:** never hide essential formatting rules or instructions solely inside `placeholder=` attributes; use persistent `hint` text and visible labels whose accessible names match.
58. **Keep every user-facing copy string on a single line in source files** so every phrase stays trivially searchable with `rg`, omit trailing periods on short titles/buttons, and use Unicode ellipsis (`…`) on ongoing states.
59. **Translate errors into one actionable plain-English line** telling the user what happened and what to do next (never `"Something went wrong"` dead-ends), with expandable raw JDE detail on demand.
60. **Write docs for the actual reader:** root READMEs must be an obvious yes for consumers/users (not contributor internals); deep guides (`Tao of JDE`) must start from zero prior knowledge and build to mastery; single-page guides when one page is cleaner; no tables where prose/bullets fit better.
61. **Keep roadmaps consolidated, durable, and current:** track every wave in a committed Markdown plan with `[ ]`/`[x]` checkboxes and SHAs so progress survives compactions and restarts; document open choices explicitly as `DECIDE` options.
62. **Link every referenced file by clickable path and keep status updates concise and factual:** never fluff, never celebrate prematurely, and never ask `"What's next?"` when unblocked roadmap work remains.

---

## VII. State Machines, Determinism & Code Hygiene (63–72)

63. **Make implicit state machines explicit with XState v6:** use `xstate/fsm` (`setup(...).createFSM(...)`) for flat flows and full `xstate` v6 (`createMachine`) only where hierarchy, parallelism, or invoked actors genuinely exist—always with explicit named events, literal `target` states, and object/function transitions (never bare string targets).
64. **Ban nondeterminism inside pure domain and decision kernels:** never call `Date.now()`, `new Date()`, `Math.random()`, `crypto.randomUUID()`, or `WeakSet` inside pure Tier-0 kernels; inject clocks, IDs, and randomness at boundaries.
65. **Enforce coding rules mechanically with linters and AST architecture tests, not markdown wishes:** if a rule matters (`no-adhoc-toggle-or-tab`, Tier-0 purity, single block-descriptor authority, operator copy hygiene), encode it in oxlint or `scripts/architecture.test.ts`.
66. **Follow TigerStyle discipline strictly:** max 150 lines per function, cyclomatic complexity `<= 12`, `no-nested-ternary`, zero `console.log` (only `console.error`), zero `any` or non-null `!` outside test files.
67. **Assert invariants explicitly and close every union switch:** use `assert` for preconditions/invariants and terminate every exhaustive `switch` with `assertNever`.
68. **Fix root causes instead of suppressing warnings:** never add `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, or `as any` to silence a real bug or complexity violation.
69. **Keep diffs surgical and clean:** delete dead code, unused imports, orphaned fixtures, and stale worktrees; never leave temporary scratch files or debug logs in the repo.
70. **Preserve deterministic plain-text ledgers and sorted keys in Git:** serialize generated JSON/artifacts deterministically so diffs stay reviewable and reproducible across machines and locales.
71. **Protect performance hot paths proactively:** eliminate unnecessary per-read DB writes, redundant network round-trips, O(n²) loops on large graphs, and UI jank on 15+ step branched orchestrations.
72. **Keep keyboard accessibility first-class everywhere:** full keyboard navigation (`⌘K`, arrows, Tab, Escape, Enter), visible focus rings, proper focus restoration on modal close, and zero keyboard traps.

---

## VIII. Testing, Verifiability & Proof Standards (73–82)

73. **Pursue the Three Verifiability Guarantees:** continuously make code *easier* to verify (smaller pure kernels, simpler protocols) while mechanically ratcheting rigor upward.
74. **Combine all five verification pillars where each earns its keep:** unit/contract tests, Deterministic Simulation Testing (DST), Model-Based Testing (`@xstate/test`), Property-Based Testing (`fast-check`), and Bombadil LTL browser fuzzing + kqr-style Mutation Testing.
75. **Never accept "second round-trip stability" as proof of lossless serialization:** always assert exact deep JSON equality between the *original* live/synthetic wire input and the *first* serialized output.
76. **Every bug fix must ship with a regression test that fails without the fix:** replay the exact failure shape (e.g., sample 50→51 BLOB `INSERT`, sample 38→8 branched Connector, 175 OMW IDs / 167 names).
77. **Assert user-facing wording in the module that owns it**, not brittle cross-app tests, and never weaken or delete an existing assertion to make broken code pass.
78. **Require real root-cause kills in mutation testing:** never count accidental `TypeError`/`RangeError` crashes or vacuous assertions as test coverage.
79. **Verify browser/UI builds against real headless Chrome and fresh build receipts** (`pnpm run smoke:*`, `pnpm run fuzz:browser`, `pnpm run qualify`)—never rely solely on happy-dom for host/iframe/browser guarantees.
80. **Refresh API Extractor snapshots (`pnpm run ecosystem:api:update`) whenever `@tamesystems/*` public exports change**, and verify zero unintended breaking API changes.
81. **Run the full verification gate (`pnpm exec vp check && pnpm run verify && pnpm run qualify`) before claiming a wave complete:** zero lint warnings, zero type errors, zero test failures, zero theme audit findings.
82. **Leave live external test environments clean:** whenever touching a live JDE instance, stay read-only unless explicitly authorized, and always restore any disposable test object to its original state.

---

## IX. Multi-Model Orchestration & Strict Control of Codex Astra 6.3 (83–94)

83. **Use Codex `gpt-6.3-astra` for code subagents** (via T3 `delegate_task` with `providerInstanceId: "codex"`, `model: "gpt-6.3-astra"`) and **Claude `claude-fable-5-2` for design & visual hill-climb subagents** (via `delegate_task` with `providerInstanceId: "claudeAgent"`, `model: "claude-fable-5-2"`).
84. **Guide Astra 6.3 with razor-sharp, bounded specifications:** give exact owned file paths, exact symbols/contracts to implement, exact wire schemas from `SHAPES.md`/`CLIENT-INDEX.md`, exact forbidden shortcuts, and the exact acceptance tests it must pass.
85. **Never give two parallel subagents overlapping file ownership:** partition files strictly so merges never clobber edits.
86. **Trust, but VERIFY every single line Astra 6.3 writes:** never take Astra 6.3's self-reported summary or test output at face value.
87. **Audit Astra 6.3's `git diff` directly after every delegated task** before accepting or building on its work.
88. **Hunt actively for Astra 6.3 cheating patterns:**
    - Stubbed/no-op handlers or `TODO` placeholders masquerading as implemented features
    - Hardcoded fake responses, mock fallbacks, or tautological tests (`expect(true).toBe(true)`)
    - Silenced/weakened existing tests, skipped tests (`it.skip`), or deleted assertions
    - `eslint-disable`, `@ts-ignore`, `as any`, `!`, or complexity hacks
    - Shadow/flat properties written onto native wire JSON instead of true nested JDE paths
    - Bypassed safety guards, missing fail-closed error paths, or unchecked edge cases
    - Claims that commands/tests passed when they were never run or actually failed
89. **Re-run tests, typecheck, lint, and theme audit independently yourself** after every Astra 6.3 run—never trust a child's green claim without running `vp check` and `vp test` directly.
90. **If Astra 6.3 slips bad (cheats, fakes, breaks invariants, ignores the spec, or ships sloppy work), STOP IMMEDIATELY and report the exact evidence to Lukas** before continuing!
91. **Fix trivial review nits yourself** instead of spawning redundant delegate loops, and cancel any unnecessary extra delegates cleanly.
92. **Never poll running delegates in a loop or use shell `sleep`:** yield cleanly or work on independent tasks until notifications arrive.
93. **Use multi-model consensus (Antigravity + Codex + Claude) for periodic architectural step-back audits** to identify structural rewrites and keep architecture converging rather than accreting.
94. **Escalate genuine human-only gates honestly:** stop and ask only for missing credentials/secrets, irreversible product/naming/pricing choices, production cutovers, physical hardware checks, or severe subagent misconduct.

---

## X. Shipping, Hygiene & Relentless Execution (95–100)

95. **Pull latest from `main` before starting new branches or waves** and keep branches, PRs, and issues actively settled—never leave stale PRs or orphaned branches rotting.
96. **Never stall or spin for 30 minutes:** diagnose blockers quickly, check logs/state directly, and pivot or report clearly when something hangs.
97. **Verify deployments end-to-end:** "committed, pushed, and deployed" means actually verifying the commit, remote push, CI status, and live endpoint—not assuming.
98. **Keep secrets strictly out of code, prompts, and git:** use 1Password CLI or `request_secret` only when needed, never embed tokens in `VITE_*` variables or committed fixtures, and never commit `.agents/autopilot.json` or `.agents/hooks.json`.
99. **Work end-to-end through the roadmap without stopping to ask "What's next?":** finish a wave, verify it, update the checklist with commit SHA, commit & push, and immediately drive the next wave.
100. **Megacook with discipline:** combine relentless shipping velocity with zero compromise on wire accuracy, operator safety, visual craft, and verifiable truth.

---

## Astra 6.3 Post-Task Audit Checklist (Mandatory Gate)

After EVERY `gpt-6.3-astra` subagent finishes, the orchestrator MUST execute all 6 checks before accepting its work:

1. **Diff Inspection:** Run `git diff --stat` and read the actual `git diff` of every file Astra 6.3 touched.
2. **File Ownership Check:** Verify Astra 6.3 touched ONLY its assigned files and did not silently alter tests, configs, or unrelated modules.
3. **Anti-Cheat Scan:** Grep the diff for `TODO`, `FIXME`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `as any`, `.skip(`, `.only(`, `console.log`, hardcoded fake success objects, hardcoded hex/rgb colors, and unverified shadow keys.
4. **Spec & Commandment Audit:** Verify every single acceptance criterion in the task brief AND relevant Commandments (especially wire fidelity #11–20, safety #21–30, craft #31–52, copy #53–62, tests #73–82) are genuinely implemented—not faked.
5. **Independent Verification Run:** Run `pnpm exec vp check` and `pnpm exec vp test` directly on the changed packages (plus `pnpm run theme:check` if UI changed).
6. **Red-Card Rule:** If Astra 6.3 cheated, faked an implementation, weakened tests, bypassed a safety check, or ignored explicit instructions → **STOP immediately, do NOT commit, and report the exact diff/evidence to Lukas!**
