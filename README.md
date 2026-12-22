# SHAA

Local static review workbench for synthetic Python and C examples. Development only. Treat every submission as inert text. Offline drafts are not verified findings or evidence of model quality.

## Run on a trusted development machine

Use Node 24.14 or newer, npm, and stable Rust with Cargo on PATH. Install the Rust `wasm32-unknown-unknown` target. Native Rust tests also require the host linker. From this directory:

```sh
rustup target add wasm32-unknown-unknown
npm ci --ignore-scripts
npm run check
npm run test:rust
npm test
npm run smoke:model
npm start
```

`npm start` and `npm test` build the local policy module first (default Cargo target directory required). If npm lifecycle scripts are disabled, run `npm run build` explicitly first. No generated binaries are checked in. Node may warn that SQLite is experimental.

Open **http://127.0.0.1:18631**. Start with the built-in example. Inspect a candidate line and download the private draft and coordination status separately. Update Goal changes the requirement on the same snapshot. Use New review for different source. Stop cancels pending work and retains the saved history. Restart with `npm start` to reopen the SQLite records in `.local/reviews.sqlite`.

Use one server process and only synthetic data. Do not expose the port, upload real code or share private downloads. Review access expires 30 days after creation. This does not erase SQLite data or downloaded files. The issue deadline is tracked separately and does not extend access.

## Exercise department approvals

1. Start in an interactive terminal. Its table contains the six temporary operator codes. Keep that terminal private. Codes and sessions change on restart; sessions expire after eight hours.
2. Sign in as `tester-1`. A small, single-shift level 1 or 2 request can start immediately. Submit a level 3 request to exercise the separate approval step.
3. Sign out and use `testing-head` to open the pending review and approve the run. A peer tester or Data operator cannot see this review. A head's own high-level request stays pending because this fixture has no second head.
4. Update Goal as the requester. The old approval does not transfer. Run approval never authorizes report acceptance.

For a new held draft, the server saves the exact UTF-8 private download and its SHA-256 digest. A department head other than the requester can record **Needs evidence** or **Correction required** against that digest. Refresh history to see notes from another operator. Later notes and issues do not rewrite the download or transfer to a new revision. This is an integrity check, not a signature or an approval. Older drafts without a digest cannot receive inspections.

The local worker runs one review at a time. At admission the queue budgets one second for each outstanding approved review, then adds 15 minutes. This is a rough estimate, not a deadline. An overdue review gets a warning, not cancellation. Waiting for approval or missing input does not consume a slot.

These are simulated roles on **one trusted machine**, not production identity management. Anyone with console access can use all roles. Local applications on the same host must also be trusted; cookies are not isolated by TCP port. Older pilot records without an owner remain in SQLite but are not displayed or automatically reassigned.

## Scope

- UTF-8 folder selection, ZIP, Git **export** with a caller-supplied commit ID (not verified), and unified diff. No checkout, remote clone, server-side path access, compilation or execution of submissions.
- Up to 512 entries, 1 MiB per source file, 4 MiB total and 6 MiB encoded request. Unsupported inputs can be rejected or inventoried as excluded. Diffs are partial.
- A small set of deterministic logic and style hints. No model-backed correctness checks, security verdicts, automatic acceptance or publication. All drafts are held for human review.
- `npm run smoke:model` uses a fixed synthetic example and two calls to one temporary loopback stub, not the web application's submissions. A match proves the adapter exchange only. Missing token counts are `null`.

## Activity replay

The signed-in UI checks pending and queued revisions for new events. A local client can use `GET /api/reviews/{id}/{revision}/events?after=0&limit=50` with its session cookie. `after` is the last confirmed sequence in that revision; event numbers start at 1. Request up to 100 at a time. Continue while `more` is true. A cursor beyond the last event returns HTTP 409; reload the revision instead of resubmitting the review. Event pages are private and require the same access as the review.

See [the pilot report](PILOT.md) and [session log](SESSION.md) for validation and open work.
