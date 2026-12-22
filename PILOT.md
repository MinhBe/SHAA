# SHAA offline pilot — engineering checkpoint

**Status: usable for local synthetic workflow exercises, not production acceptance.**

## Verified in the development workspace

- Node 24.14.1, Cargo 1.100.1. TypeScript type check, JavaScript syntax check, Rust-to-WebAssembly build, 45 Node tests and 8 native Rust policy tests passed. No browser walkthrough or fresh-machine install was performed.
- Two pending reviews saved before server startup were recovered. The activity log stores assessment, Builder, consistency and template events. Stopped or superseded revisions reject late stage updates. Interrupted offline checks may restart from the beginning; this is not per-stage checkpoint recovery.
- HTTP tests cover create, duplicate request, revision history, stop, stale writes, issue reporting, cross-origin rejection, restart and separate revision downloads. The synthetic matrix covers Python and C over folder, ZIP, Git export and diff, including a misleading comment. Submitted code is not run.
- The server processes one queued review at a time. History lists only identifiers, state, revision and a requirement preview. Private detail is requested separately. Status downloads contain fixed coordination codes only.
- Rust enforces action/state eligibility and the correction limit through WebAssembly. Other Rust policy tests, including fairness and approvals, are **not** proof of integrated user accounts or acceptance controls.

## Permissions, substitutions and usage

- The Windows sandbox blocked Git's credential helper. The approved GitHub push was retried with wider access using the existing login. No credentials were added to the repository.
- Authorized scope: isolated pilot and public source checkpoint. Legacy applications, their data, held-out answers, credentials, toolchains and local databases are excluded from publication. No VPS or company-source transfer was authorized or attempted by the pilot.
- Development substitutes: Node/TypeScript and local SQLite host the pilot; browser code uses plain JavaScript. No T3 runtime integration or full Rust service yet. Stop retains history rather than deleting it; confirm archive policy before real use.
- Offline reviews make zero inference calls. The standalone adapter smoke test makes two synthetic HTTP requests to a local stub per run. Neither stub name represents an independent model. No inference tokens are reported. Development assistant and delegated-session token totals are unavailable, not zero. The chat provider was excluded from new delegated work.
- The pilot has no authorization to release drafts. SHALLOW_VERIFICATION is mandatory. Approval of endpoint ownership, permitted source scope and distinct model versions is required before any live review. Do not treat a matching model label as proof of identity.

## Still open

Real independent verification, semantic requirement coverage, full report acceptance, authenticated roles, durable per-job checkpoints, timed waiting, retention controls, live source change notifications and direct Git intake remain unproven or absent. The held-out detection and false-alarm criteria have not been measured. The offline rule checks cannot establish that a project is clean.
