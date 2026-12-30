# Ignition project golden files

These files capture the deterministic completion-stack fixture in `scripts/ignition-generators.test.ts`. The baked view uses the player component and its mutation hooks. The native view includes a form with one mutation button and one readiness check, both with the required tag list. The fixture exercises accented text and a supplementary Unicode character.

After an intentional generator change, regenerate the golden files and review the diff.

```sh
pnpm exec vp test run scripts/ignition-generators.test.ts -t 'matches the committed Ignition' -u
```
