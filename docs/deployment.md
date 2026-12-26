# Deployment

Cloudflare Workers is the primary host. The `fleet-pi-web` Worker serves the web UI and APIs. Each signed-in user's `UserPiDurable` object runs Cloudflare Agents SDK `PiHarness` and stores hosted transcripts in SQLite. Daytona stores workspace files and artifacts. Neon supplies Managed Auth, per-user settings and credentials, the AI Gateway, and read-only pre-Durable chat history.

Trust zones are in [ADR 0002](adr/0002-cloudflare-neon-deployment-trust-zones.md).

## Neon provisioning (`neon.ts`)

From repo root:

```bash
neon link
neon checkout main   # or your branch
pnpm neon:deploy     # provisions Managed Auth and AI Gateway
pnpm auth:migrate
pnpm chat:migrate
pnpm neon:env-pull   # writes NEON_* vars to .env.local
```

`neon.ts` enables:

- `auth: true` — Neon Managed Auth (OAuth-only on production `https://pi.qredence.ai`)
- `preview.aiGateway: false` — disabled on production (public deployment runs BYOK-only)
- `dataApi: false` — Data API stays off

AI Gateway requires a paid Neon plan and `aws-us-east-2`.

`neon.ts` declares a private proof bucket `fleet-pi-spike` under
`preview.buckets` only (not for transcripts or Daytona workspace). When that
bucket is deployed, `neon env pull` injects branch `AWS_*` S3 vars — keep them
for the spike script; do not treat them as Bedrock credentials. The `.neon`
branch pin is gitignored.

## Hosted environment variables (Cloudflare Workers)

### Neon Managed Auth (recommended)

| Variable                                               | Required | Notes                                                                       |
| ------------------------------------------------------ | -------- | --------------------------------------------------------------------------- |
| `NEON_AUTH_BASE_URL` or `NEON_AUTH_URL`                | Yes      | Managed Auth base                                                           |
| `NEON_AUTH_COOKIE_SECRET`                              | Yes      | ≥32 chars; cookie gate                                                      |
| `VITE_NEON_AUTH_URL`                                   | Yes      | Client proxy target                                                         |
| `NEON_AUTH_JWKS_URL`                                   | Yes      | JWT verification                                                            |
| `NEON_AUTH_ISSUER`                                     | Yes      | Fail-closed bearer JWTs                                                     |
| `FLEET_PI_CHAT_DATABASE_URL`                           | Yes      | `fleet_pi_app` role; mirrors + settings                                     |
| `BETTER_AUTH_SECRET`                                   | Yes      | BYOK AES-GCM encryption                                                     |
| `NEON_AI_GATEWAY_TOKEN`                                | Optional | Omit in public BYOK-only production                                         |
| `NEON_AI_GATEWAY_BASE_URL`                             | Optional | Omit in public BYOK-only production; pair with token when set               |
| `VITE_PUBLIC_POSTHOG_KEY` / `VITE_PUBLIC_POSTHOG_HOST` | Optional | PostHog product analytics (browser)                                         |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`            | Optional | OAuth via Managed Auth; register callbacks on the active workers.dev origin |

### Legacy Better Auth (when no Neon Auth URL is set)

`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `FLEET_PI_AUTH_DATABASE_URL`, `FLEET_PI_CHAT_DATABASE_URL`

### Daytona

Users need BYOK `daytona` in `pi_user_providers`. Do **not** set org `DAYTONA_API_KEY` for end-user sandboxes on Cloudflare.

Optional: `DAYTONA_WEBHOOK_SECRET`, `FLEET_PI_REPOSITORY_URL`

## Cloudflare Workers (`apps/web/cloudflare.config.ts`)

The web app (UI, Neon-managed auth proxy, chat API, session list) runs as the
Worker `fleet-pi-web` via `@cloudflare/vite-plugin` v2 and `nodejs_compat`.
The separate `fleet-pi-codemode` Worker stays on
`apps/web/codemode/wrangler.jsonc` and deploys with Wrangler.

- Build: `pnpm --filter web build:cloudflare` (sets `FLEET_PI_TARGET=cloudflare`,
  which enables the Cloudflare plugin in `vite.config.ts` and writes Build
  Output to `apps/web/.cloudflare/output/v1/`). Local workerd dev:
  `pnpm dev:cloudflare` starts the private Code Mode worker beside
  `fleet-pi-web`. Secrets stay in `apps/web/.dev.vars` (gitignored).
  `pnpm --filter web preview:cloudflare` previews the production build, which
  omits that dev-only worker, so `CODEMODE_SANDBOX` is not served locally there.
- Production deploy is the CircleCI `deploy-production` job on `main`. It
  deploys the private `fleet-pi-codemode` Worker with Wrangler, then deploys
  `fleet-pi-web` with `cf deploy --prebuilt --tag pi-storage-v3`.
  `pnpm --filter web deploy:cloudflare` updates only `fleet-pi-web` and must
  not be used to ship production.
- PR previews: label `cloudflare-preview` builds with
  `CLOUDFLARE_PREVIEW_BUILD=true` and
  `FLEET_PI_CODEMODE_PREVIEW_WORKER=fleet-pi-codemode-pr-<number>`, then runs
  `cf previews deploy --prebuilt --preview-name pr-<number>`. Preview secrets
  are uploaded and audited with `wrangler preview secret --worker-name
  fleet-pi-web` (because `cf` does not yet provide preview secret commands).
  Note that `cf previews deploy` has no `--ignore-base-config` flag; keep
  production secrets out of the dashboard Preview base configuration so the
  secret audit remains a pure safety net. Secrets are scoped to the Neon branch
  `preview/pr-<number>` on `vars.NEON_PROJECT_ID` (soft-art). CI refuses
  upload when the preview `fleet_pi_app` URL is missing or matches
  `FLEET_PI_PRODUCTION_CHAT_DATABASE_URL`; only an allowlisted secret set is
  applied (no production `DAYTONA_*` or org `OPENAI_*`; preview Neon AI Gateway
  uses branch-scoped `PREVIEW_NEON_AI_GATEWAY_*` GitHub secrets mapped to
  `NEON_AI_GATEWAY_*` on the Worker). Required repo secrets for labeled PR
  previews include `FLEET_PI_PRODUCTION_CHAT_DATABASE_URL`,
  `FLEET_PI_PRODUCTION_NEON_AUTH_BASE_URL`, `NEON_API_KEY`, `vars.NEON_PROJECT_ID`,
  `PREVIEW_NEON_AUTH_COOKIE_SECRET`, `PREVIEW_BETTER_AUTH_SECRET`, and
  `PREVIEW_NEON_AI_GATEWAY_TOKEN` / `PREVIEW_NEON_AI_GATEWAY_BASE_URL`.
  CI runs `assert-preview-worker-secrets resolve` once: it polls the Neon
  `preview/pr-<number>` branch, derives Neon Auth base/JWKS/issuer from the
  Postgres endpoint, and writes those values (plus the chat database URL) to
  step outputs for build/validate/write — no second Neon poll. Do not inject
  repo secrets `PREVIEW_NEON_AUTH_BASE_URL` / `JWKS` / `ISSUER` into the
  workflow; they silently override derivation. To force overrides, set all
  three env vars together and `PREVIEW_NEON_AUTH_USE_OVERRIDES=1` (partial
  sets fail closed). Auth hostnames must embed the preview endpoint id
  (`ep-….neonauth.…`). Set `vars.FLEET_PI_APP_ROLE` when the runtime role is
  not `fleet_pi_app` (soft-art uses `fleet_pi_app_v2`).
- Runtime mode: `FLEET_PI_DEPLOYMENT=cloudflare` (`cloudflare.config.ts`
  `worker.env`) makes
  `isHostedDeployment()` true: sessions live in `/tmp` only for the
  request and Neon (`pi_sessions` read-back) is the source of truth.
- Entry: `src/server.ts` wraps TanStack Start's handler in a per-request
  scope (`lib/runtime/request-scope.ts`). Workers forbid reusing I/O objects
  across requests, so Neon `Pool`s (chat mirror and legacy Better Auth) are
  created per request there; transaction-scoped RLS (`set_config(
'app.current_user_id', $1, true)` inside `BEGIN … COMMIT`) works unchanged
  over `@neondatabase/serverless` WebSockets. Hyperdrive is not needed.
- Global scope: Workers reject timers/random values at module load.
  `scripts/cloudflare/worker-global-scope-shims.ts` patches the one dependency
  that does this in SSR (`@neondatabase/auth` tab id); our own module-level
  timers (session circuit breaker, reindex limiter) are lazy.
- Secrets: `cf workers secrets update --worker fleet-pi-web` (or
  `wrangler secret put` / `wrangler secret bulk` with `--name fleet-pi-web`) from
  the env on the SSD — at least `FLEET_PI_CHAT_DATABASE_URL` (pooled, `fleet_pi_app`),
  `NEON_AUTH_BASE_URL`, `NEON_AUTH_JWKS_URL`, `NEON_AUTH_ISSUER`,
  `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (the workers.dev origin),
  `BETTER_AUTH_TRUSTED_ORIGINS`, provider keys and Daytona keys.
  `VITE_NEON_AUTH_URL` is a build-time (client) variable: repo variable for CI.
- Neon Auth: add the workers.dev origin to the project's Neon Auth trusted
  domains, otherwise sign-in from the Worker is rejected.
- Limits: the gzip bundle is ~6.6 MB, so the account needs the Workers Paid
  plan (10 MB limit). Features that need a real filesystem or processes
  (local workspace projection/provenance, npm package installs) degrade the
  same way they do on Cloudflare; tools run in Daytona.
- Hosted split: the Worker serves the UI, Settings, and catalog. A new
  `/api/chat` turn on Cloudflare addresses `ctx.exports.UserPiDurable` (isolated
  automatically in Previews) by the signed-in user id. The object keeps the
  transcript and any in-flight task.
  `DELETE /api/chat/account` also erases the
  user's Durable Object storage. Readiness does not require object-storage
  environment variables.

## Build

```bash
pnpm --filter web build:cloudflare
pnpm verify-deployment-readiness   # when migration URLs set
```

See [deployment release gate](runbooks/deployment-release-gate.md) for production checklist.

## CI/CD

`.github/workflows/ci.yml` runs lint, typecheck, test, build, e2e, `validate-agents-md`, knip, jscpd, syncpack, and tech-debt scans on PRs and `main`.

CircleCI runs the same validation gates on every push and PR. The project is
`fleet-pi` in the standalone org `circleci/SomxVLJYMpo86z6XUrZBUq`, driven by a
GitHub App pipeline definition with an `all-pushes` trigger, and configured by
`.circleci/config.yml`. It runs lint/format/guards, typecheck, syncpack, the web
unit tests, build, knip, jscpd, tech-debt, `validate-agents-md`, and
`deploy-readiness`.

The project `gh/Qredence/fleet-pi` in the separate OAuth org `gh/Qredence` was
fed by a legacy repository webhook (`https://circleci.com/hooks/github`), which
ran a duplicate pipeline on every push. That webhook has been deleted
(`gh api -X DELETE repos/Qredence/fleet-pi/hooks/639718649`), so only the
standalone org's `all-pushes` trigger starts a pipeline now.

The `gh/Qredence` project entity and its read-only `CircleCI` deploy key still
exist but can no longer start a pipeline. Do not re-run `circleci project
follow` for `gh/Qredence/fleet-pi`: it recreates the webhook and restarts the
duplicate.

### Deployment split

CircleCI is the only **production** deployer. One pipeline owns the
`fleet-pi-web` Worker, so two deploys can never race on the same script:

- `deploy-readiness` runs on every push, with the same prod-shaped and
  preview-shaped `verify-deployment-readiness` placeholders as the GitHub Actions
  release gate. It also runs the Durable Object tests and builds the private
  Code Mode Worker. It needs no credentials. The migration probes self-skip.
- `deploy-production` runs automatically on `main` once `deploy-readiness`
  passes. It deploys the private `fleet-pi-codemode` Worker first, deploys
  `fleet-pi-web` with the `pi-storage-v3` version tag, and records the deployment in the
  Deploys UI (`fleet-pi-web` in `production`, version = short SHA) with
  `circleci run release plan/update`. It needs the `fleet-pi-deploy` context:
  `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `VITE_NEON_AUTH_URL`.
  There is no approval gate: `deploy-readiness` is the safety check, and it has
  already run by the time this job starts.
- `.circleci/rollback.yml` is a separate, trigger-less definition for manual
  `wrangler rollback`.

`VITE_NEON_AUTH_URL` is compiled in by Vite at build time and is the only signal
that enables Managed Auth in the client, so `deploy-production` fails fast if it
is missing or looks like a CI placeholder — otherwise the deploy would ship an
app that silently falls back to local anonymous auth.

GitHub Actions keeps **preview** deploys only
(`.github/workflows/cloudflare.yml`, PRs labelled `cloudflare-preview`). PR
previews each deploy a private `fleet-pi-codemode-pr-<number>` Worker and
bind that preview to it. They use their own Durable Object namespace and Neon
preview branch.

`.github/workflows/neon_workflow.yml` manages one Neon preview branch per same-repo PR (Dependabot and fork PRs are skipped; they have no secrets):

- Project: repo variable `NEON_PROJECT_ID` (must be the non-production `soft-art-21843403` project) and secret `NEON_API_KEY`.
- Branch: `preview/pr-<number>` (PR number only: stable across head-branch renames, and no branch-name injection into the delete action), child of `main`, expires after 14 days, deleted when the PR closes.
- On open/reopen/push: `pnpm chat:migrate` (also reconciles `fleet_pi_app` grants) and `pnpm auth:migrate` on the direct owner URL, then a schema-diff comment against `main`. Connection outputs are masked.
- Cloudflare PR previews (label `cloudflare-preview`) receive the pooled
  `fleet_pi_app` URL for that branch via `assert-preview-worker-secrets.ts`
  and `NEON_API_KEY` / `vars.NEON_PROJECT_ID`.

## Devcontainer

`.devcontainer/devcontainer.json` — Node 24, pnpm, port 3000 forwarded, `pnpm install` on create.
