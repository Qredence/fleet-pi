# Deployment release gate

Operator and CI workflow for promoting Fleet Pi on Cloudflare Workers with
Neon-backed auth and Pi session mirroring.

## What the gate checks

`pnpm verify-deployment-readiness` validates:

- Required hosted env vars for Neon Managed Auth and chat mirroring
- Preview trust-zone markers (`FLEET_PI_DEPLOYMENT_TRUST_ZONE=preview`)
- Distinct preview/production database markers on Preview
- Optional owner-connection probes when migration URLs are set:
  - `FLEET_PI_AUTH_MIGRATION_DATABASE_URL`
  - `FLEET_PI_CHAT_MIGRATION_DATABASE_URL`

The web app also calls `assertDeploymentReadyOnBoot()` during Better Auth
initialization on hosted Workers so missing secrets fail before serving auth routes.

## CI

The `cloudflare-release-gate` job in `.github/workflows/ci.yml` runs:

1. `pnpm --filter web build:cloudflare`
2. `pnpm verify-deployment-readiness` for production-shaped env (`FLEET_PI_DEPLOYMENT=cloudflare`)
3. `pnpm verify-deployment-readiness` for preview-shaped env (marker must appear in chat database URLs)
4. Optional owner-connection probes when GitHub Actions secrets are configured:
   - `FLEET_PI_AUTH_MIGRATION_DATABASE_URL`
   - `FLEET_PI_CHAT_MIGRATION_DATABASE_URL`

When migration secrets are absent, CI still enforces env + preview URL/marker checks.
Operators must run the owner-connection probe locally before production promotion.
That probe includes the Data API privilege check (`authenticated` and `anonymous`
must not hold grants on `pi_*`). CI also fails when `neon.ts` sets `dataApi: true`
or the chat migrate runner imports `chat-postgres-data-api-auth`.

The `deploy-readiness` job in `.circleci/config.yml` runs the same three checks
with the same placeholders, so both systems gate the same properties. It needs
no credentials; the migration probes self-skip unless
`FLEET_PI_CHAT_MIGRATION_DATABASE_URL` is set in the CircleCI project.

## CircleCI production deploy

CircleCI is the only production deployer. GitHub Actions keeps preview deploys
only, so exactly one pipeline owns the `fleet-pi-web` Worker.

1. `deploy-readiness` passes on `main`.
2. `deploy-production` runs automatically. It verifies the deploy configuration
   (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `VITE_NEON_AUTH_URL`) and
   refuses to continue if any is missing or `VITE_NEON_AUTH_URL` looks like a CI
   placeholder — that variable is compiled in at build time and is the only
   signal that enables Managed Auth, so a placeholder build would ship an app
   with local anonymous auth.
3. It then runs `circleci run release plan` (opening a PENDING deployment for
   component `fleet-pi-web` in environment `production`), builds, deploys
   `fleet-pi-codemode` with Wrangler and `fleet-pi-web` with
   `cf deploy --prebuilt` from `apps/web`, and closes the deployment as SUCCESS
   or FAILED.

There is no approval gate. `deploy-readiness` is the safety check and it has
already run; a human hold after it only delayed the deploy without testing
anything the pipeline could not test itself. `serial-group` keeps two pushes
from overlapping.

If a deploy needs to be undone, use the rollback definition below.

### Rollback

`.circleci/rollback.yml` is a trigger-less definition, started by hand:

```bash
pnpm --filter web exec wrangler deployments list --name fleet-pi-web   # find versions
circleci pipeline run \
  --project circleci/SomxVLJYMpo86z6XUrZBUq/VugchWoosMNMTsS2niYAQi \
  --definition-id 05ff1bdc-6dd3-4803-afdf-8a58d369bc97 \
  --branch main \
  --parameters target_version=<worker-version-id> \
  --parameters reason="why"
```

The job validates the `pi-storage-v3` tag and runs `wrangler rollback <version>
--name fleet-pi-web --yes` with the `fleet-pi-deploy` context.

### Pi Durable storage upgrade

The first request to an existing `UserPiDurable` records a pre-migration SQLite
bookmark in the Worker logs, then renames its Pi 1.2 schema atomically. Pi
Durable 1.8 opens and upgrades the resulting `pi_` tables. The Durable Object
binding, class, user IDs, conversation IDs, and tombstones are preserved.

After an object opens on Pi 1.8, deploy a forward fix or roll back to another
`pi-storage-v3` version. For a damaged object, use its logged bookmark to
assess an individual Cloudflare point-in-time recovery. Restoring to that
bookmark reverts subsequent writes to the whole object, including its workspace.

On the isolated Worker Preview, sign in with two accounts. Open existing
history, send a hosted turn, reload during generation, and verify the same
conversation reaches its final answer. Repeat with Stop and a queued
follow-up. Verify archive read and deletion, then enable MCP and Code Mode
in the test account and verify one tool call through each. Run a Plan turn
and check that both tools are absent.

## Pre-promotion checklist

1. Apply auth grants: `pnpm auth:migrate`
2. Apply chat mirror migrations: `pnpm chat:migrate`
3. Run readiness with owner URLs:
   ```bash
   FLEET_PI_AUTH_MIGRATION_DATABASE_URL=... \
   FLEET_PI_CHAT_MIGRATION_DATABASE_URL=... \
   FLEET_PI_DEPLOYMENT=cloudflare \
   pnpm verify-deployment-readiness
   ```
4. Production deploy is the CircleCI `deploy-production` job on `main`. Do not
   run `pnpm --filter web deploy:cloudflare` to ship production: that script
   updates only `fleet-pi-web` and leaves the Code Mode Worker behind.

## Neon projection and recovery

Hosted transcripts live on the Durable Object. The Neon `pi_*` projection is
fail-open and is not the chat stream. The mirror pool stays at most 5
connections (limits below). `pnpm chat:maintain`
is retired (see below). Production `main` has a
daily snapshot schedule (see
[Production backups and recovery](./neon-backup-recovery.md)); record the
latest recovery point before a production promotion.

### Chat mirror Postgres pool (NEON-013)

**How many DB connections can the mirror pool use? At most 5 per pool.**

The pool is created by `createChatPostgresPool()` in
`apps/web/src/lib/db/pi-session-ownership-db.ts` and used through
`getChatPostgresPool()` by the `pi_*` mirror modules for the Worker mirror,
session ownership checks, and recovery.

| Setting                   | Value                                           | Meaning                                             |
| ------------------------- | ----------------------------------------------- | --------------------------------------------------- |
| `max`                     | `5`                                             | Hard cap on open connections per pool               |
| `idleTimeoutMillis`       | `30_000`                                        | Idle connections close after 30 s                   |
| `connectionTimeoutMillis` | `5_000`                                         | A query waiting for a free slot fails after 5 s     |
| Max lifetime              | none                                            | Connections live until idle timeout or process exit |
| Role                      | `fleet_pi_app` via `FLEET_PI_CHAT_DATABASE_URL` | Non-owner; RLS applies                              |

Scope and concurrency:

- **Cloudflare Worker:** uses the same factory per request, not a
  module-scoped pool. See
  [worker-postgres-connections.md](./worker-postgres-connections.md) (CF-003)
  for the Worker budget.
- The in-process Pi runtime cap is `MAX_CONCURRENT_RUNTIMES = 50`
  (`apps/web/src/lib/pi/server-runtime.ts`); runtimes share the 5 slots.
- Neon's pooled endpoint (PgBouncer) accepts far more client connections than
  this, so the 5-connection cap is the binding limit, not Neon.

The pool stays: the Worker mirror, session ownership checks and recovery all
use it. Change the numbers in
`createChatPostgresPool()` and this table together.

### `chat:maintain` retired (NEON-011)

`pnpm chat:maintain` (`apps/web/scripts/maintain-chat-mirror.ts`) was removed
and is not scheduled. It ran `VACUUM FULL` + `REINDEX` on `pi_user_settings`
and `VACUUM ANALYZE` on four other `pi_*` tables. Nothing it did is still
needed:

- Migration `20260807_db_optimization_2` lowered
  `autovacuum_vacuum_threshold` / `autovacuum_analyze_threshold` to 10 on
  `pi_user_settings` and `pi_user_providers`, the only tables that never hit
  the default thresholds. Neon autovacuum now keeps them and the larger
  tables vacuumed and analyzed.
- The `pi_*` projection is optional and fail-open; hosted transcripts live on
  the Durable Object, so mirror bloat cannot affect chat turns.
- Retention stays with `pnpm chat:purge` (90-day TTL), which is unchanged.

If bloat comes back, check `pg_stat_user_tables` (`last_autovacuum`,
`n_dead_tup`) and tune reloptions in a `chat:migrate` migration before
reintroducing a scheduled job.

## Preview Workers (PR)

Label `cloudflare-preview` on a PR to deploy an isolated Worker Preview. CI
refuses upload when the Neon preview branch `fleet_pi_app` URL is missing or
matches production. See `.github/workflows/cloudflare.yml` and
`apps/web/scripts/cloudflare/assert-preview-worker-secrets.ts`.

- `.github/workflows/neon_workflow.yml` creates and deletes the Neon preview
  branch per PR. It needs the repo secrets `NEON_PROJECT_ID` and `NEON_API_KEY`.
- Previews deploy an allowlisted secret set. Feature-branch previews also need
  `BETTER_AUTH_SECRET` and `FLEET_PI_AUTH_DATABASE_URL` on that set, not only
  on production.
- Neon Managed Auth signup is open, so keep the deployment closed-beta until
  restricted signups exist.

## Related

- [Worker Postgres connection budget](./worker-postgres-connections.md)
