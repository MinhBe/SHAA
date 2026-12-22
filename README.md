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

Use one server process and only synthetic data. This is not a multi-user deployment: local clients can access the private records. Do not expose the port, upload real code or share private downloads. There is no automatic retention cleanup yet.

## Scope

- UTF-8 folder selection, ZIP, Git **export** with a caller-supplied commit ID (not verified), and unified diff. No checkout, remote clone, server-side path access, compilation or execution of submissions.
- Up to 512 entries, 1 MiB per source file, 4 MiB total and 6 MiB encoded request. Unsupported inputs can be rejected or inventoried as excluded. Diffs are partial.
- A small set of deterministic logic and style hints. No model-backed correctness checks, security verdicts, automatic acceptance or publication. All drafts are held for human review.
- `npm run smoke:model` uses a fixed synthetic example and two calls to one temporary loopback stub, not the web application's submissions. A match proves the adapter exchange only. Missing token counts are `null`.

See [the pilot report](PILOT.md) for validation and open work.
