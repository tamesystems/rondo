# E1 Pages Agent Guide

Monorepo of static single-page apps deployed inside JD Edwards EnterpriseOne as Classic Pages
(`Upload HTML Content`). Built with Remix 3 (`remix/component`, **not** React; mounted directly
without a router) and bundled by Vite+. Each app builds a static `dist/` that `pnpm run package`
zips for EnterpriseOne, which supplies identity and AIS orchestration calls. See
`docs/JDE_CLASSIC_PAGES.md`.

## Layout

- `packages/jde*`, `packages/durable-effects`, `packages/floor-*`: the public `@tamesystems/*` SDK (spec and progress in `docs/ECOSYSTEM_PACKAGES.md`).
- `packages/rondo-*`: Rondo product packages. `apps/studio` (Stacks Studio), `apps/player` (Classic Page player), `apps/player-android` (Expo handheld player), `apps/web` (marketing site, docs, live Studio).
- Code map, dependency order and runtime flows: `docs/ARCHITECTURE.md`. Read it before a change that crosses packages.

**Import boundaries** (enforced by `scripts/architecture.test.ts`): `rondo-host`, `rondo-packager`, and the `./core`, `./format` and `./links` subpaths never import `remix/component` or `@tamesystems/rondo-ui`.

## Where things go

- `packages/rondo-host`: `assert`, `assertNever`, error helpers, EnterpriseOne host/HTTP transports, AIS v2/v3 servlets (`ais-services.ts`), `/discover.ais` + `/capabilities.ais`, dev proxy env parsing.
- `packages/rondo-stacks`: `StackSpec`, strict-CSP `eval.ts`, `classifyJdeOutcome`, `StackSession`, preflight linter (`lint.ts`), Mode A catalog (`jde-catalog.ts`), `<StackRenderer>`.
- `packages/rondo-packager` and `scripts/`: build, zip validation, E1 Shell harness, release tooling. `release.ts` takes a `Tools` object, so its tests run against real temporary git repositories with the slow steps faked.

## Commands

```sh
pnpm dev               # apps/studio dev server
pnpm player:dev        # apps/player dev server
pnpm web:dev           # apps/web dev server
pnpm check             # format, lint, types across the workspace
pnpm test              # all tests
pnpm run verify        # everything: format, lint, types, theme, drift, statecharts, tests
pnpm run smoke:all     # real Chrome E1 shell smoke tests (Studio & Player)
pnpm run theme:generate && pnpm run theme:check   # after any token change
pnpm run check:statecharts                         # after any state machine change
```

**While iterating, run the narrowest check:** `pnpm exec vp test run <file>` for the test you are working on, and `pnpm check` for lint and types. Fix every reported error before re-running. Run `pnpm run verify` once, before committing, not after each fix.

The other scripts (release, packaging, Ignition, baking/ejecting stacks, fuzzing, mutation, fixtures capture) are in `package.json`. Read the script before running it.

## Docs

- `docs/ROADMAP.md`: forward-looking roadmap and open decisions.
- `docs/ARCHITECTURE.md`: the map. Update it when a flow or a dependency changes.
- `docs/DESIGN.md`: interface principles, tokens, review rubric.
- `docs/TESTING.md`: what each test level establishes and the rules for a test.
- `docs/RELEASING.md`: versions, `pnpm release`, recovering a release.
- `WRITING_STYLE.md`: operator-facing copy rules (enforced by `e1-rules/operator-copy-hygiene`).

## Environments

- Embedded in EnterpriseOne: calls `top.AISProxy.callOrchestration` (AIS v1) and `top.getUserId`.
- `vp dev` without config: offline mock (rows containing `FAIL` fail, `LONGFAIL` gives a long
  error). `?no-services` previews an empty catalog; `?slow` holds requests open for 3 seconds.
- `vp dev` with `.env.local` (see `.env.example`): AIS via a dev-server proxy that adds Basic auth
  server-side. Never put credentials in `VITE_*` variables; those are bundled.
- `VITE_LEARN_URL` / `VITE_PROCESS_DOCS_URL`: header documentation links, set at build time.

## Conventions that keep changes local

- Design tokens (colors, themes, density, type, spacing, radii, shadows, z-index) originate in `packages/rondo-ui/tokens/*.tokens.json` and compile through Kento (`pnpm run theme:generate`, checked by `pnpm run theme:check`). Never hardcode raw colors, font sizes or z-index layers in UI packages, or hand-type token scales in `styles.ts` or `theme.tsx`.
- TigerStyle, with these settings: 150 lines per function, `any`/`!` in tests only. Elsewhere an invariant goes through `assert` (from `@tamesystems/rondo-host`), and an exhaustive `switch` ends in `assertNever`.
- User-facing copy stays on one line, even past 100 columns, so it stays searchable.
- `xlsx` comes from SheetJS's own CDN (npm stopped at 0.18.5); the lockfile pins the tarball's integrity.
- Parse external data once, where it enters, then trust the type. `parseStackSpec` (`packages/rondo-stacks/src/spec.ts`) and `parseStackPatch` (`stack-patch.ts`) validate at every entry point. Execution responses don't get a schema: `classifyJdeOutcome` / `@tamesystems/jde-wire` `classifyReply` is their parse step and keeps the raw body.
- Block container traversal and `{{...}}` binding-reference parsing live only in `packages/rondo-stacks/src/block-descriptors.ts` and `binding-refs.ts` (enforced by `scripts/architecture.test.ts`). Never duplicate `section`/`split` recursion or template-prefix tables.
- Session state is replaced, not cleared. Async work checks it still belongs to the session, and uncertain writes settle to `unknown` behind explicit operator reconciliation, never silently retried.
- Assert user-facing wording in the tests of the module that owns it, not in app-level tests.
- Lint enforces `complexity`, `max-lines-per-function`, `no-nested-ternary`, `no-console` (except `console.error`), `e1-rules/no-adhoc-toggle-or-tab`, and promise and switch checks. Fix the cause rather than disabling.

## State machines (XState v6)

- Flat lifecycles use `xstate/fsm` (`setup(...).createFSM(...)`, see `packages/rondo-stacks/src/session-fsm.ts`). Use full `xstate` (`createMachine`, `createActor`) only for hierarchical/parallel states, timers or invoked actors.
- Use object/function transitions only, never bare string targets. `xstate` and `@xstate/test` are pinned to exact v6 betas in the `pnpm-workspace.yaml` catalog.
- Before writing machines or model-based tests, read `.agents/skills/xstate-v6/SKILL.md` and `.agents/skills/model-based-testing/SKILL.md`. Example: `packages/rondo-stacks/src/stack-session.model.test.ts`. Protocol rules: `docs/models/` (checked by `pnpm run check:statecharts`).

## Remix notes

Read `./.agents/skills/remix/SKILL.md` and `node_modules/remix/INDEX.md` before using unfamiliar
Remix APIs. Ignore server-only parts (asset server, `remix/node-*`, render middleware HTML). Component tests need a DOM, so they use
`// @vitest-environment happy-dom`. Tests import from `vite-plus/test`.
