# Security Policy

## Reporting a Vulnerability

Rondo and the `@tamesystems/*` SDK packages integrate with JD Edwards EnterpriseOne AIS/JAS endpoints, session tokens, and plant-floor gateways. Please **do not** report security vulnerabilities through public GitHub issues or pull requests.

Instead, report vulnerabilities privately using **GitHub Private Vulnerability Reporting** (`Security` -> `Advisories` -> `Report a vulnerability` on [tamesystems/rondo](https://github.com/tamesystems/rondo/security/advisories/new)).

Please include:

- The affected package(s) or app(s) and version/commit SHA.
- Steps to reproduce or a minimal proof of concept.
- Potential impact (for example: credential/token exposure, bypass of mutation guards, XSS/CSP escape, or unsafe Ignition Gateway tag access).

We aim to acknowledge reports within 3 business days and coordinate a fix and disclosure timeline with you.

## Security Design Notes

- Never place AIS credentials, passwords, or session tokens in `VITE_*` build-time variables or commit `.env.local` files.
- Classic Page stacks run with strict CSP expression evaluation (no `eval` / `new Function`) and require explicit operator confirmation and durable checkpointing before ERP mutations.
- Ignition HMI deployments proxy `/jderest/*` through the Gateway so ERP credentials stay off plant-floor browsers, and enforce explicit OPC-UA tag allowlists and `Good`-quality gates.
