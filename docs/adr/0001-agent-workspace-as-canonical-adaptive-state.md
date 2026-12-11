# ADR 0001: `agent-workspace/` as canonical adaptive state

## Status

Accepted — 2026-05-10

## Context

Fleet Pi keeps durable memory, plans, skills, evals, artifacts, and
workspace-installed Pi resources in repository files. A cache, projection
database, or hidden runtime state must not become the source of truth.

## Decision

- `agent-workspace/` is the canonical durable adaptive state for Fleet Pi.
- Any database is a projection and query layer rather than the source of truth.
- durable learning updates write files in canonical workspace paths instead of
  mutating only runtime memory or projection rows.
- Projection database rows point back to files where possible so reviewers can
  trace query results to canonical paths.
- Git diff and revert stay central to reviewing, auditing, and undoing adaptive
  state changes.

## Consequences

- `.pi/settings.json` stays a compatibility bridge to workspace-native Pi
  resources.
- `agent-workspace/indexes/` may store projection data, but it is not canonical
  memory.
- Session history stays Pi-compatible. Workspace changes must not require
  rewriting persisted Pi session files.
- Read-only Plan Mode stays in force.
