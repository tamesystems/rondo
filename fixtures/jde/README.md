# Live JD Edwards EnterpriseOne AIS Captures (`fixtures/jde/`)

This directory holds **sanitized, real AIS JSON replies** captured from `JDV920` (or `JPY920`) so
`pnpm run check:jde-drift` can continuously verify that Rondo parses and classifies
live EnterpriseOne responses without drift.

## How to capture a real orchestration reply

1. Run your orchestration in JDE Orchestrator Studio or via your local `.env.local` AIS proxy and
   save the raw JSON response to a temporary file (e.g., `/tmp/reply.json`).
2. Sanitize and save it with `pnpm capture:jde`:

```sh
pnpm capture:jde \
  --page=studio \
  --orchestration=YOUR_ORCH_NAME \
  --env=JDV920 \
  --input=/tmp/reply.json \
  --expect=success
```

3. Verify the capture immediately:

```sh
pnpm run check:jde-drift
```

`capture:jde` redacts common tokens, emails, host origins, table-qualified user/workstation fields,
and request IDs (`rid`), and writes a metadata header alongside the fixture. Always review the
generated JSON manually before committing to confirm no site-specific or customer business values
remain.
