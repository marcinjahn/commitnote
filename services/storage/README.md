# commitnote storage service

The storage service is the HTTP service behind the "Native storage" option of commitnote. It keeps
encrypted notes repos and shares for clients that don't use a GitHub or GitLab repository. It is a
Rust Cloudflare Worker with two SQLite-backed Durable Object classes, it runs on Cloudflare, and it is
designed to cost nothing: it stays within the Workers Free plan.

## What it stores

- `NotesRepo`: one Durable Object per notes repo ID. It holds the public parameters, the verifier,
  the blobs, the commits, the per-path change log and the current file list.
- `Share`: one Durable Object per share.

Deleting a notes repo removes its object's whole storage at once, leaves no marker and leaves shares
alone.

Objects are created in the EU jurisdiction.

The Worker itself is stateless: it does routing, CORS, request size checks and forwarding. The service
stores only ciphertext, encrypted paths and public parameters, never a passphrase or a key, and it logs
nothing about requests. When it answers `server_error`, the Worker or Durable Object writes the
runtime's error message to the console; with persisted logs off, only an open real-time tail sees
it. The HTTP API is versioned under `/v1` and has no Cloudflare-specific semantics;
[`openapi.yaml`](openapi.yaml) describes it as an OpenAPI 3.1 document.

## Layout

- `crates/storage-core`: runtime-independent logic, unit-tested natively.
- `crates/storage-worker`: the Worker and the Durable Objects.
- `crates/storage-tests`: the zero-cost configuration check and the HTTP-level tests.
- `openapi.yaml`: the OpenAPI 3.1 description of the `/v1` HTTP API, linted by `check`.
- `wrangler.toml`: the Worker configuration, including the plain variables.
- `justfile`: the recipes below.
- `scripts/test-http.sh`: starts a fresh local service for the HTTP-level tests, or runs them against a given URL.

## Prerequisites

- Rust, pinned by `rust-toolchain.toml` (1.100.1 with the `wasm32-unknown-unknown` target). `rustup`
  installs it on first use.
- `worker-build` 0.9.0: `cargo install worker-build --version 0.9.0 --locked`. It needs the OpenSSL
  development files.
- Node.js 22 or newer.
- Wrangler 4.173.1 and the Redocly CLI 2.92.0 (the OpenAPI linter), pinned dev dependencies: run `npm ci` in `services/storage/`.
- [just](https://just.systems).

The service uses Wrangler because the `cf` CLI does not support Rust Workers. `cf` is the tool for
account, zone and DNS operations.

## Local development

Run the recipes from the repository root as `just -f services/storage/justfile <recipe>`, or as
`just <recipe>` inside `services/storage/`. None of them needs a Cloudflare account.

- `build`: bundle the Worker and validate the configuration, without contacting Cloudflare.
- `check`: `cargo fmt` check, clippy with warnings denied, for the native crates and for the wasm
  Worker crate, and the Redocly lint of `openapi.yaml`, with warnings as errors. It runs offline with
  telemetry off.
- `test`: the `storage-core` unit tests and the zero-cost configuration check.
- `dev [port]`: run the Worker locally in `workerd`. The default port is 8787.
- `test-http [base-url] [-- cargo test args]`: run the HTTP-level tests. They are three test targets:
  `http` (API behaviour that is safe against any deployment), `rows_written` (tests that read the
  `Commitnote-Rows-Written` header, so the server needs `REPORT_ROWS_WRITTEN=true`) and
  `storage_cap` (tests that fill a notes repo up to its storage cap, then replace its history or
  delete the notes repo).
  Without a base URL the script starts a fresh local service with a small storage cap and
  rows-written reporting, and runs all three. With a base URL it runs `http`, adds `rows_written`
  when `STORAGE_SERVICE_REPORTS_ROWS_WRITTEN=true`, and adds `storage_cap` when
  `STORAGE_SERVICE_CAP_BYTES` is set to the server's cap and is at most 10000000. It prints which
  targets it left out and why. For example,
  `STORAGE_SERVICE_REPORTS_ROWS_WRITTEN=true just test-http http://127.0.0.1:8787`.

The timing probe is an ignored test. Run it with:

```sh
STORAGE_TEST_TARGET=measurements STORAGE_TEST_CAP_BYTES=200000000 just test-http -- --ignored --nocapture
```

## Configuration

All settings are plain Worker variables in the `[vars]` table of `wrangler.toml`. There are no
secrets. A missing variable takes its default. An unparsable value makes every request fail with
`server_error`.

| Variable                       | Default                 | Meaning                                                         |
| ------------------------------ | ----------------------- | --------------------------------------------------------------- |
| `NOTES_REPO_STORAGE_CAP_BYTES` | `200000000`             | Storage cap of one notes repo, in bytes                         |
| `SHARE_MAX_IMAGES`             | `20`                    | Maximum number of images in one share                           |
| `SHARE_MAX_BYTES`              | `50000000`              | Maximum size of one share, in bytes                             |
| `MAX_REQUEST_BODY_BYTES`       | `7340032`               | Maximum request body size, in bytes                             |
| `ALLOWED_ORIGINS`              | `https://commitnote.eu` | Comma-separated origins allowed by CORS                         |
| `REPORT_ROWS_WRITTEN`          | `false`                 | Adds the diagnostic `Commitnote-Rows-Written` header, for tests |

## Zero cost

Zero cost is absolute: nothing billable is ever enabled.

- The Cloudflare account stays on the Workers Free plan with no payment method. Never add one, and
  never enable R2, Workers Paid or any paid add-on.
- The configuration may declare only the two Durable Object bindings.
  `crates/storage-tests/tests/deployment_config.rs` fails on any other binding, on
  `limits`, placement or environments, on enabled logs or traces, and on `workers_dev` or
  `preview_urls`.
- Persisted logs, invocation logs and traces are off.
- When a free daily allowance runs out, Cloudflare refuses work until 00:00 UTC. Clients show
  "service limit reached" when they can read the refusal; in a browser it usually appears as a
  network error, because Cloudflare's refusal carries no CORS headers. Nothing is billed.

## Deployment

The official service is deployed only from GitHub Actions (`.github/workflows/storage.yml`). Do not
deploy it from a workstation. To run your own service, see "Running your own storage service" in the
[repository README](../../README.md#running-your-own-storage-service).

- On every change under `services/storage/`, the workflow builds, checks and tests the service.
- Its deploy job runs on `main` only when both secrets `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID` exist. Otherwise it is skipped.
- You can start it by hand (`workflow_dispatch`): `gh workflow run storage.yml --ref main`.
- The deploy publishes the Worker on the custom domain `api.commitnote.eu`, so the service URL is
  `https://api.commitnote.eu`. `workers.dev` and preview URLs are off.
- After deploying, the job requests the public parameters of an unknown notes repo on that domain and
  fails unless it answers 404 `{"error":"not_found"}`. The request is read-only.

## Checking a deployment

`just -f services/storage/justfile test-http <base-url>` and `just test-native-contract <base-url>`
(from the repository root) check a deployed service end to end. Both are safe against production:
they never fill a notes repo and never run the timing probe. One run of both on the Workers Free
plan uses and leaves behind the following.

- Daily allowances used: about 950 Worker requests and 950 Durable Object requests (under 1 percent
  of 100,000 each; the `http` target makes about 25 delete requests and the contract run about
  94), about 6,400 rows written (under 7 percent of 100,000) and about 3,800 rows read (under 0.1
  percent of 5,000,000).
- Data left behind: both suites delete the notes repos they create. What remains is the shares the
  suites do not delete, about 25 per run and under 7 MB with the rest of a run's data. Their IDs are
  random and never printed, so nobody can reach them.
- Run them rarely on a free-plan account, and not near the end of a UTC day if the service is in
  use, because the allowances reset at 00:00 UTC.

A zone with Cloudflare's Browser Integrity Check on may refuse a request with an unusual or missing
User-Agent, for example the default one of a scripting language's HTTP library, with a 403 from
Cloudflare before it reaches the service. That answer is not part of the API and has no JSON error
body. Clients and test tools should therefore send an ordinary User-Agent. A self-hoster can turn
Browser Integrity Check off for the API host.

## Putting it in production

These steps are manual and are done once. Follow them in order, in one sitting. Each says who does it
and what to check.

1. **Cloudflare account** (the owner). Use a Cloudflare account on the Free plan with no payment
   method, and confirm under Billing that no payment method is stored. Do not enable R2 or Workers
   Paid. The free daily allowances are counted per account, so other Workers in the same account share
   them with the storage service; a dedicated account avoids that.
2. **Add the zone `commitnote.eu`** (the owner), on the Free plan, in the dashboard or with the `cf`
   CLI (`cf zones create`; see `cf zones create --help`). Adding the zone changes nothing live until
   the nameservers move. Then review the imported DNS records against the current DNS (for example
   with `dig` against the current nameservers) using this checklist:
   - apex `A` and `AAAA` records for GitHub Pages;
   - `www`;
   - `stats` (analytics);
   - every `MX` record;
   - every `TXT` record at the apex (SPF and others);
   - verification `TXT` records under subdomains, such as the GitHub Pages domain verification record
     (`_github-pages-challenge-<owner>`), which automatic import often misses;
   - any other subdomain in use.

   Add what is missing. Set every record to "DNS only" (grey cloud). Do not create a record for `api`:
   the deploy creates it.

3. **Move the nameservers at the registrar** (the owner; Namecheap: Domain List, Manage, Nameservers,
   Custom DNS) to the two nameservers Cloudflare shows for the zone. If DNSSEC is on at the registrar,
   turn it off first. **Email forwarding warning:** if the domain's `MX` records point to the
   registrar's email forwarding service, check whether that forwarding keeps working once the domain
   uses custom nameservers. If it does not, set up another forwarding service before or right after
   the switch, or mail to the domain stops arriving. Wait until Cloudflare marks the zone active, then
   check that `https://commitnote.eu`, `www` and the analytics endpoint still work.
4. **Create a scoped API token** (the owner) in the Cloudflare dashboard from the "Edit Cloudflare
   Workers" template, limited to this account and the `commitnote.eu` zone.
5. **Add the GitHub Actions secrets** `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (the
   repository owner) in the repository settings.
6. **First deploy** (the repository owner). Run the workflow on `main`
   (`gh workflow run storage.yml --ref main`) and watch it. The deploy creates the `api.commitnote.eu`
   DNS record and certificate itself. Check that
   `https://api.commitnote.eu/v1/notes-repos/aaaaaaaaaaaaaaaaaaaa/public-parameters` answers 404 with
   `{"error":"not_found"}`.
7. **Turn Native storage on in the web app** (the repository owner), only after the service is
   verified live. Add the repository variable holding the service URL `https://api.commitnote.eu`
   that the Pages workflow passes to the web build. The next Pages deploy then offers Native storage.

## Recovery

The service has no restore operation, so it promises no server-side recovery. Cloudflare documents
point-in-time recovery for SQLite-backed Durable Objects over the last 30 days, but the service does
not use it. A user's own export is their only backup. There is no off-site backup.

Deleting a notes repo is immediate and cannot be undone, and there is no backup to restore it from.
