# Fleet Pi Docs

Start here if you want the human-facing documentation for Fleet Pi.

## Recommended path

1. Read [Quick Start](quickstart.md) to run the app locally.
2. Read [Agent Workspace](agent-workspace.md) to understand the durable
   `agent-workspace/` model.

## Guides

- [Quick Start](quickstart.md) — recommended standalone setup and smoke checks
- [Agent Workspace](agent-workspace.md) — what lives in `agent-workspace/` and
  why it exists
- [Adaptive Workspace Contract](adaptive-workspace.md) — canonical durable
  state and projection rules
- [Daytona Stateful Sandbox](daytona.md) — run Fleet Pi in Daytona with
  `agent-workspace/` mounted on a persistent volume
- [Pi integration](pi-integration.md) — server runtime, sessions, models, and
  extensions
- [Plan mode](plan-mode.md) — read-only planning and tool allowlists
- [Runtime SDK Integration Seams](runtime-sdk-integration.md) — current runtime
  integration boundaries for deeper platform work
- [Testing](testing.md) — unit, end-to-end, and manual chat checks

## Operating

- [Deployment](deployment.md) — Cloudflare Workers is the primary host.
  Hosted transcripts live in the user's Durable Object. The Daytona volume
  holds harness files and artifacts.
- [Security](security.md) — trust boundaries, auth, and dependency advisories
- [Runbooks](runbooks.md) — runtime troubleshooting and incident response
- [Deployment release gate](runbooks/deployment-release-gate.md) — pre-promotion
  checklist
- [DB role rotation](runbooks/db-role-rotation.md) — zero-downtime rotation of
  the `fleet_pi_app` Neon role and the Worker database URLs
- [Worker Postgres connections](runbooks/worker-postgres-connections.md) —
  Worker connection budget against Neon (CF-003)
- [Production backups and recovery](runbooks/neon-backup-recovery.md) — daily
  snapshot schedule, RPO, and restore for production `main`
- [ADRs](adr/) — accepted architectural decisions

## Reference

These files are generated. Fix the generator or its sources, never the output.

- [Architecture](architecture.md) — generated runtime/component overview
- [API Reference](api.md) — generated API contract
- [Project Structure](project-structure.md) — generated monorepo map

## Contributor links

- [README](../README.md) — public repo overview
- [CONTRIBUTING](../CONTRIBUTING.md) — contribution workflow
- [AGENTS](../AGENTS.md) — repo-specific operating conventions for coding
  agents
