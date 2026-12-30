# E1 Pages Agent Guide

Static single-page apps that run inside JD Edwards EnterpriseOne as Classic Pages. Built with **Remix 3 (`remix/component`), not React**, mounted without a router, bundled by Vite+. Read `./.agents/skills/remix/SKILL.md` and `node_modules/remix/INDEX.md` before using unfamiliar Remix APIs; ignore its server-only parts. Code map and package boundaries: `docs/ARCHITECTURE.md`. Host behavior: `docs/JDE_CLASSIC_PAGES.md`.

## Checking your work

- While iterating, run the narrowest check: `pnpm exec vp test run <file>` or `pnpm exec vp test run --since-last-run` (affected tests since the last run; fall back to `pnpm exec vp test run` when selection is empty/uncertain and always before finishing; use `--last-failed` only to retry known failures, never after a new edit).
- For static checks, run `pnpm exec vp check --fix` to auto-format and apply safe fixes, or `pnpm exec vp check --continue-on-error` (and `pnpm check`) to see formatting, lint, and `tsrs` type errors in one pass. Fix every reported error before re-running.
- For Vite+ cached tasks (`check:all`, `theme:cached`, `statecharts:cached`, and `vp run --cache`), inspect cache hit/miss plans with `pnpm exec vp run --dry-run --json <task>`. Use `pnpm exec vp run <script>` (or `pnpm run <script>`) for `package.json` scripts rather than bare `vp <name>`.
- Run `pnpm run verify` once, before committing, not after each fix.
- Lint and `scripts/architecture.test.ts` enforce import boundaries, design tokens and single-authority files. When one fails, fix the cause; never disable the rule.
- Tests import from `vite-plus/test`. Component tests need `// @vitest-environment happy-dom`.
- Component tests that rely on real CSS layout, `@layer`/`@container`, `getBoundingClientRect`, drag/pointer geometry, focus order, or `ResizeObserver` go in `*.browser.test.tsx` (run via `pnpm run test:browser`), never `happy-dom` with mocked rects.

## Running locally

- `pnpm dev` with no config runs an offline mock: rows containing `FAIL` fail, `LONGFAIL` gives a long error, `?no-services` shows an empty catalog, `?slow` holds requests for 3 seconds.
- With `.env.local` (see `.env.example`), AIS goes through a dev-server proxy that adds Basic auth server-side. **Never put credentials in `VITE_*` variables; they are bundled.**

## Rules the tooling can't check

- Parse external data once, where it enters (`parseStackSpec`, `parseStackPatch`), then trust the type. JDE execution replies have no schema; `classifyJdeOutcome` is their parse step and keeps the raw body.
- Session state is replaced, not cleared. Async work checks it still belongs to the session. Uncertain writes settle to `unknown` behind operator reconciliation, never silently retried.
- Every defect fix names its defect class and adds or extends that class's mechanical guard (a test, lint rule or `scripts/architecture.test.ts` check), so the whole class fails the build, not just the instance (R10.6).
- Invariants go through `assert`, and exhaustive switches end in `assertNever` (both from `@tamesystems/rondo-host`). `any` and `!` only in tests.
- User-facing copy stays on one line so it stays searchable, and follows `WRITING_STYLE.md`. Assert wording in the owning module's tests.
- State machines: `xstate/fsm` for flat lifecycles, full `xstate` v6 only for hierarchy, timers or actors; object/function transitions only. Read `.agents/skills/xstate-v6/SKILL.md` first.

## Delegated work

- Briefs for delegated agents start from `.agents/delegation/BRIEF_TEMPLATE.md` and go out only after `pnpm run brief -- --fill draft.md > brief.md` passes. That inserts `.agents/delegation/STANDING_RULES.md` and an id line the agent echoes back.
- A delegated branch is gated with `pnpm run gate:delegate` on a clean commit: diff hygiene, `verify`, and mutation testing scoped to the branch. Only the orchestrator passes `--allow=<rule>[@<path>]`, after reading the finding.
- Merge only with `pnpm run merge:gated -- <commit>`. It fast-forwards to a commit with a passing receipt. To combine several branches, gate the combined chain.
- What a merge needs depends on its risk tier (`.agents/delegation/risk-policy.json`; `pnpm run tier -- <commit>` or `merge:gated -- <commit> --explain` shows it). **auto**: the passing gate is enough. **review**: the orchestrator reads the diff and passes `--reviewed="<what it checked>"`. **user**: ask the user the exact question `pnpm run tier` prints, in plain words, and pass their answer as `--approved="<their words>"`. Do not ask the user about auto or review merges. Pushing main deploys to production and is always the user's call.
- Run `pnpm run line:daily` once a day after `pnpm run gate:main` on a clean main: it snapshots escapes to main per 1,000 merges, first-pass and gate-catch shares, outcome-eval recall (`pnpm run outcome-eval` replays history against the hygiene rules and tiers) and flakes, and exits 1 with alerts when any moved the wrong way.
- The line stops (andon) when `pnpm run gate:main` fails on main, or with `pnpm run andon -- pull --reason=...`. While stopped, briefs are refused and only a merge marked `--fixes-andon` lands. Restart with `pnpm run andon -- clear` once main is gated green, naming the cause and the poka-yoke.
- A delegated try that fails its gate or review is thrown away, not patched: `pnpm run reset:delegate -- <task> --branch=... --cause=... --caught-by=... --poka-yoke=<brief|commit>`. The next try needs a changed brief; the third reset escalates the task to the user.
- Log every accepted, sent-back or reverted result in `docs/verifiability/defect-ledger.jsonl` (`pnpm run defects` prints the rates). When review catches the same cause twice, add a rule to `scripts/delegate-hygiene.ts`.
