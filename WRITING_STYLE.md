# Rondo Product Writing

Write plain, direct, sentence-case copy for JD Edwards EnterpriseOne operators without blame,
celebration, or internal jargon (never expose internal enum values, raw orchestration names, HTTP
status codes, credentials, tokens, or stack traces in primary headlines).

## Consistent terminology

- Preserve JDE identifiers, leading zeros (employee IDs, item numbers, branch/plants, order
  numbers), and actual units verbatim from validated data.
- Call the system of record **JD Edwards** or **EnterpriseOne** consistently—never mix internal
  table names (`F4201`, `F95921`) into user-facing labels.
- Use **service** in user-facing copy when referring to a configured orchestration (keep
  `Operation` / `orchestration` in code).

## Clear actions & persistent feedback

- Name the specific action on every button (`Submit`, `Export failed rows`, `Start a new upload`,
  `Cancel run`)—never vague labels like `OK`, `Yes`, `Proceed`, or `Execute`.
- Omit trailing periods on short titles, labels, and buttons; use the Unicode ellipsis (`…`), not
  three periods (`...`), on ongoing action labels (`Loading…`, `Sending…`).
- Never rely on color alone for status: pair icon + label + tint on every badge, banner, and row.
- Keep user-facing copy on one line in source files so every phrase stays searchable with `rg`.

## Epistemic honesty about JD Edwards outcomes

JD Edwards is the sole authority for committed transactions, and AIS orchestrations generally have
no automatic rollback or idempotency key:

- Never claim a request succeeded unless the response confirmed it.
- Distinguish **failed** (JD Edwards rejected it; safe to fix and retry) from **unconfirmed**
  (timeout, dropped connection, unreadable reply, or lost frame; it may have taken effect).
- Never offer a one-click retry or include unconfirmed rows in a failed-rows export. Tell the user
  to check JD Edwards first before re-sending.
- Translate errors into one plain-language summary line, and keep the raw response expandable on
  demand for troubleshooting.

## Copy check

Before shipping UI text, verify: (1) specific action verbs on buttons; (2) no vague `"Something
went wrong"` or `"Invalid input"` dead-ends—always say what happened and what to do next; (3)
status wording matches actual JDE evidence, especially for partial or unconfirmed outcomes; (4)
visible labels and accessible names agree.
