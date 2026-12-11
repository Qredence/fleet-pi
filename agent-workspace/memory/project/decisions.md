# Decisions

Durable project decisions and rationale for Fleet Pi's Pi-native agent workspace.

## Domain and architecture records have explicit authority

- Decision: Treat executable contracts as the current behavior authority, accepted ADRs as binding architectural decisions, `CONTEXT.md` as the concise domain glossary, and this file as source-linked operational recall.
- Status: Active.
- Context: Fleet Pi's model is described across runtime schemas, manifests, ADRs, context, memory, explanatory docs, and generated docs; stale prose must not silently override a live contract or accepted decision.
- Rationale: An explicit hierarchy keeps domain vocabulary concise, architectural rationale durable, and explanatory docs repairable when they drift.
- Consequences: Architectural changes that supersede an ADR require a new ADR; explanatory and generated docs must be corrected at their sources; this file summarizes decisions but does not amend them.
- Source: `docs/adr/0005-authority-of-domain-and-architecture-records.md`, `CONTEXT.md`.

- Decision: Treat `agent-workspace/` as Fleet Pi's persistent agent operating surface, not as incidental storage.
- Status: Active.
- Context: Fleet Pi needs long-term memory, self-improvement artifacts, policies, plans, evals, and runtime resource orientation that survive browser refreshes, process restarts, and individual Pi sessions.
- Rationale: Keeping adaptive state in `agent-workspace/` makes it visible, reviewable, source-controlled, and separate from app product code.
- Consequences: Memory synthesis, backlog curation, eval artifacts, and staged Pi resources should land in `agent-workspace/`; app code should only change when an approved implementation requires it.
- Source: `agent-workspace/AGENTS.md`, `agent-workspace/ARCHITECTURE.md`, `.pi/extensions/workspace-context.ts`.

## .pi remains the Pi compatibility bridge

- Decision: Keep `.pi/settings.json` and trusted `.pi/extensions/*` as runtime bridges while routing workspace-native resources to `agent-workspace/pi/*`.
- Status: Active.
- Context: Pi expects packages, skills, prompts, extensions, provider defaults, model defaults, and thinking settings in Pi-compatible settings.
- Rationale: This preserves native Pi behavior while giving Fleet Pi a durable workspace-native resource layer.
- Consequences: Resource installation tools should update Pi-compatible paths but avoid hiding durable adaptive resources in transient runtime state.
- Source: `.pi/settings.json`, `.pi/extensions/resource-install.ts`, `.pi/extensions/lib/resource-install.ts`.

## Mode boundaries govern autonomy

- Decision: Use Agent mode for coding, Plan mode for read-only reasoning, and Harness mode for workspace/resource management.
- Status: Active.
- Context: Fleet Pi needs self-improvement without uncontrolled app-code mutation or unsafe tool use.
- Rationale: Mode-specific allowlists let the system distinguish normal coding, planning, and durable workspace evolution.
- Consequences: Harness mode is the right place for memory synthesis, backlog curation, staged resource installation, and workspace management; app-code mutation remains approval-sensitive.
- Source: `apps/web/src/lib/pi/plan-mode.ts`, `agent-workspace/AGENTS.md`.

## Memory should be synthesized, not dumped

- Decision: Canonical memory files should contain compact, source-linked durable facts rather than raw transcripts.
- Status: Active.
- Context: Pi sessions and provenance can produce large amounts of raw context, but startup context needs concise recall material.
- Rationale: Small curated memory is easier to trust, search, inject, and evaluate.
- Consequences: Session summaries and raw research should be synthesized into `memory/project/*` only when they are durable and broadly useful.
- Source: `.pi/extensions/lib/workspace-memory-index.ts`, `agent-workspace/evals/memory-quality.md`.

## Neon mirror is additive and non-blocking

- Decision: The Neon Postgres mirror of Pi sessions is a convenience layer, not the source of truth. Pi JSONL remains canonical.
- Status: Active.
- Context: When `FLEET_PI_CHAT_DATABASE_URL` is set, Fleet Pi mirrors Pi session entries, run events, tool executions, and file mutations into Neon Postgres tables (`pi_*`). The mirror is opt-in and additive.
- Rationale: Making chat streaming depend on database availability would couple reliability to an optional observability feature.
- Consequences: Mirror failures must be logged but must not throw or abort the streaming response. The chat API must work identically whether or not the database is configured.
- Source: `apps/web/src/routes/api/chat.ts`, `AGENTS.md` (AI Integration section).

## Session runtime instances are retained in-memory with a TTL

- Decision: Live Pi `AgentSessionRuntime` instances are kept in memory for a short TTL (`FLEET_PI_RUNTIME_TTL_MS`, default 10 minutes) and discarded afterwards.
- Status: Active.
- Context: Aborts and follow-up prompts need to operate on the same runtime instance to preserve session continuity and allow proper queuing.
- Rationale: In-memory retention avoids re-initializing the runtime on every message; the TTL prevents unbounded memory growth.
- Consequences: Sessions beyond the TTL must fall back to creating a fresh runtime from the Pi session file. Invalid, outside, or missing session files must start a new project-scoped session rather than returning an error.
- Source: `apps/web/src/lib/pi/server-runtime.ts`, `AGENTS.md` (AI Integration section).

## Settings loaded from .pi/settings.json support hot-reload

- Decision: Allow active, in-memory Pi runtimes to hot-reload settings updates immediately when `.pi/settings.json` is modified.
- Status: Active.
- Context: Users modifying their model, provider, or thinking defaults via the Configurations tab/Settings Dialog should see those changes applied instantly on subsequent turns without re-initializing the runtime or losing session state.
- Rationale: Live reloading reduces friction and provides a seamless, responsive settings experience.
- Consequences: Every setting update writes to `.pi/settings.json` and invokes `hotReloadActiveRuntimes` to reload `settingsManager` first, conditionally reload `resourceLoader` when resource keys change, reapply model/provider selections, and re-inject BYOK keys for all active in-memory runtimes in the deployment. Provider credential saves use `hotReloadActiveRuntimesForUser` to scope BYOK refresh to the authenticated user's active sessions. Daytona infra keys are resolved from BYOK/headers separately from Pi LLM env scrubbing.
- Source: `apps/web/src/lib/pi/runtime/settings-bridge.ts`, `apps/web/src/lib/pi/runtime/hot-reload.ts`.

## Pi runtime facade; no AI SDK harness migration

- Decision: Centralize Fleet Pi's Pi SDK integration in `apps/web/src/lib/pi/runtime/` while keeping direct `@earendil-works/pi-coding-agent` usage. Do not migrate the chat engine to `@ai-sdk/harness-pi` / `HarnessAgent`.
- Status: Active.
- Context: Fleet Pi needs Pi-native settings, model registry, resource loader, and auth storage behavior without losing plan-mode extensions, Daytona tool injection, per-tenant BYOK, or in-memory runtime TTL semantics.
- Rationale: A thin runtime facade mirrors AI SDK 7 harness configuration surfaces without adopting harness dependencies that lack Fleet Pi's web-native features.
- Consequences: Provider credential IDs live in `@workspace/pi-protocol/provider-catalog`; Settings UI metadata lives in `fleet-pi/pi/config-panel/shared/provider-metadata.ts`; runtime credential resolution and hot reload live in `apps/web/src/lib/pi/runtime/`. AI SDK harness remains an optional future path for isolated sandbox agents only.
- Source: `apps/web/src/lib/pi/runtime/`, `packages/pi-protocol/src/provider-catalog.ts`.

## Daytona Sandbox handles isolated, secure executions

- Decision: Use Daytona sandbox providers to mount and run secure, isolated workspaces for tool execution (Bash, Read, Write, Edit, Grep, Find, Ls).
- Status: Active.
- Context: Fleet Pi needs to support multi-tenant, cloud-isolated workspace environments where untrusted user code or agent modifications can run safely.
- Rationale: Standard local system commands present security risks in multi-tenant or cloud deployments; Daytona provides secure virtualization.
- Consequences: When Daytona is enabled for a user, standard tool definitions are replaced with custom sandbox-operations that execute commands inside a secure microVM sandbox.
- Source: `apps/web/src/lib/daytona/sandbox-operations.ts`, `apps/web/src/lib/pi/server-runtime.ts`.

## Enable Row Level Security (RLS) for multi-tenant Postgres sessions

- Decision: Secure session storage at the database level using Postgres Row Level Security (RLS) on all `pi_sessions` and related records.
- Status: Active.
- Context: When using the Neon Postgres mirroring layer, users must only have access to their own past sessions and messages.
- Rationale: Application-level filters are prone to omission or bypass; database-level RLS provides a stronger isolation boundary for mirrored chat data.
- Consequences: The migration SQL now creates each mirrored table before enabling RLS or defining policies, so fresh databases receive the same isolation guarantees as existing ones. Database transactions set `app.current_user_id` via `set_config('app.current_user_id', ..., true)` at execution time.
- Source: `apps/web/src/lib/db/chat-postgres-schema.ts`, `apps/web/src/lib/db/pi-session-mirror.ts`.

## Remove Codex legacy tooling in favor of standalone path

- Decision: Delete Codex environment files, workspace-bootstrap zsh scripts, and docs in order to commit fully to the clean, standalone Pi-native workspace design.
- Status: Active.
- Context: Legacy hybrid setups (Codex + Pi) introduced structural drift and cognitive overhead.
- Rationale: Removing unused or redundant configurations reduces workspace noise and focuses all agents on the canonical, standalone Pi-native flow.
- Consequences: Deleted `.codex/`, `.claude/skills/`, and `docs/codex.md`. Updated root `README.md` to point entirely to the standalone setup.
- Source: `package.json`, `docs/quickstart.md`, `README.md`.

## Storage planes: Neon user DB, Durable Object transcript, Daytona volume workspace

- Decision: Neon Managed Auth + Postgres for identity/settings/BYOK (and optional `pi_*` projection); hosted transcripts on `UserPiDurable`; `agent-workspace` on Daytona volume `fleet-pi-ws-{userId}`. Neon Object Storage stays limited to the private `fleet-pi-spike` proof bucket until an ADR productizes app blobs. Optional later: Daytona external S3 mount for datasets only — not as the workspace volume.
- Status: Active.
- Context: 2026-10-17 setup linked `fleet-pi-pg18`, hardened Worker secrets, and proved Object Storage without wiring it into chat or Daytona.
- Rationale: Chat stays on the Durable Object; agents need a POSIX FS; Neon keeps user-row locality.
- Consequences: `preview.buckets` may declare only `fleet-pi-spike`; no R2; Cloudflare sandboxes stay BYOK Daytona. Spike: `agent-workspace/scratch/tmp/neon-object-storage-spike.mjs`.
- Source: `neon.ts`, `docs/daytona.md`, `docs/deployment.md`, `AGENTS.md`, `CHANGELOG.md`.

## Circuit breaker and exponential backoff for workspace bootstrap

- Decision: Implement a self-healing retry mechanism with exponential backoff and cached failures for agent workspace bootstrap failures.
- Status: Active.
- Context: If workspace bootstrap fails (e.g., due to temporary filesystem, docker, or database unavailability), subsequent immediate turns must not repeatedly retry and hammer the system.
- Rationale: Exponential backoff stabilizes the server and prevents cascading failures or thread depletion.
- Consequences: Bootstrap failures are cached within a dynamic backoff window (capped at 30 seconds). Immediate subsequent calls return the cached failure instead of re-executing. On successful execution, the backoff state resets.
- Source: `apps/web/src/lib/pi/server-shared.ts`, `apps/web/src/lib/pi/circuit-breaker.ts`.
