<div align="center">

# Fleet Pi

<img width="3522" height="1138" alt="Fleet Pi workspace" src="https://github.com/user-attachments/assets/70eeb0bd-4440-4e83-ae96-c3f9925bb181" />

[![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
[![CI](https://github.com/Qredence/fleet-pi/actions/workflows/ci.yml/badge.svg)](https://github.com/Qredence/fleet-pi/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D22.18-brightgreen.svg)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/pnpm-11.1.3-orange.svg)](https://pnpm.io/)

**A self-improving agent workspace built on [Pi](https://pi.dev/). You bring the keys and the sandbox. The agent builds the rest.**

[Try hosted](https://pi.qredence.ai) · [Quick start](#quick-start) · [Capabilities](#capabilities) · [Architecture](#architecture) · [Docs](docs/README.md) · [Changelog](CHANGELOG.md)

</div>

---

Fleet Pi is a self-hosted web workspace for the [Pi](https://pi.dev/) coding agent. Run it **locally** against your own repository or **hosted on Cloudflare Workers** with per-user Durable Objects and optional Daytona sandboxes.

Unlike stateless chat wrappers, `agent-workspace/` is Fleet Pi's durable adaptive layer — project memory, plans, skills, prompts, evals, and artifacts stored as normal Git-reviewable files. The agent writes its own skills, installs Pi resources, and adapts to your workflow over time.

## Quick start

**Prerequisites:** Node.js `22.18+` (or `24.11+` / `26+`; `.nvmrc` pins `24.22.2`), [pnpm](https://pnpm.io/) `11.1.3` (via Corepack), and an LLM provider API key (or local Ollama).

```zsh
git clone https://github.com/Qredence/fleet-pi.git
cd fleet-pi
corepack enable
pnpm install
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000):

1. Open **Settings → Providers** (or type `/settings`) and add a provider (Google Gemini, Anthropic, OpenAI, OpenRouter, Ollama, or any custom OpenAI/Anthropic/Google-compatible endpoint). Prefer environment variables instead? Copy `.env.example` to `.env` first.
2. Enable and select a model in **Settings → LLM Models** (or `/models`; switch models anytime with `/model`).
3. Send `read package.json` in chat to verify tool execution, or run `curl http://localhost:3000/api/health`.

**Other ways to run:**

- **Hosted (zero setup):** Sign in with OAuth and bring your own API key at [pi.qredence.ai](https://pi.qredence.ai).
- **Devcontainer:** Open the repo in a devcontainer ([`.devcontainer/devcontainer.json`](.devcontainer/devcontainer.json) ships Node 24, pnpm, and port `3000` forwarding).
- **Local Cloudflare Workers:** Run `pnpm dev:cloudflare` to develop against `workerd` with the private Code Mode worker enabled.
- **Full setup & deployment:** See [docs/quickstart.md](docs/quickstart.md) and [docs/deployment.md](docs/deployment.md).

## Why Fleet Pi?

| Problem                                                         | Fleet Pi's approach                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **SaaS lock-in** — proprietary cloud agent and opaque state     | **Self-hosted, BYOK, BYO sandbox** — your keys, your compute, your Git repo                            |
| **Fixed feature set** — stuck waiting on a vendor roadmap       | **Self-improving** — the agent creates skills, prompts, and installs Pi resources                      |
| **No audit trail** — unreviewable memory and hidden config      | **Git-native provenance** — memory, plans, and workspace changes live in diffable files                |
| **Shared-tenant risk** — weak boundaries between users          | **Per-user isolation** — dedicated Durable Objects, RLS-protected Postgres, and BYOK Daytona sandboxes |
| **Assembly required** — SDK parts instead of a usable workspace | **Ships as a working app** — clone, run, add a key, and start coding                                   |

## Capabilities

| Area                      | What ships today                                                                                                                                                                                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Operating modes**       | **Agent** (repo-scoped read, write, edit, bash, extensions), **Plan** (read-only exploration, structured plans, questionnaires, execute/refine), and **Harness** (`agent-workspace/` architecture and evaluation writes)                                                                                                           |
| **Permissions & safety**  | **Manual**, **Auto**, and **Full Permission** tool approval modes; workspace mutation tiers protecting `system/` and `evals/`                                                                                                                                                                                                      |
| **Chat & panels**         | Persistent resumable sessions, NDJSON streaming, inline **OpenUI** generative blocks, slash commands (`/model`, `/settings`, skills, prompts), and side panels for **Workspace**, **Pi Resources**, and **Artifacts**                                                                                                              |
| **Durable runtime**       | Hosted runs execute in per-user SQLite Durable Objects via `@earendil-works/pi-durable` (`PiHarness`): turns survive disconnects with live stream reattach, request deduplication, steering/follow-up queues, conversation forks, and parked tool-approval and questionnaire signals (15 min timeout)                              |
| **Durable workspace**     | `agent-workspace/` stores project memory, plans, skills, evals, artifacts, and workspace-installed Pi resources under `agent-workspace/pi/`                                                                                                                                                                                        |
| **Extensibility**         | TypeScript Pi extensions, built-in web access and subagents, Streamable HTTP **MCP** servers with deferred `tool_search` (configured in **Settings → Agent loop**), and isolated **Code Mode** Worker execution with journaled, permission-gated tool calls                                                                        |
| **Providers & sandboxes** | Built-in Pi providers plus custom providers (`openai-completions`, `openai-responses`, `anthropic-messages`, `google-genai`), encrypted Neon Postgres BYOK storage on hosted deploys (local file storage in `.env.local` / `.fleet/` and `.pi/settings.json`), and optional per-user **Daytona** sandboxes with persistent volumes |

## Architecture

Fleet Pi supports two runtime modes behind the same web UI:

```text
Local (pnpm dev):
  Browser → TanStack Start → Pi Coding Agent (JSONL sessions) → Repo + agent-workspace/ (+ optional Daytona)

Hosted (Cloudflare Workers):
  Browser → fleet-pi-web Worker (+ fleet-pi-codemode) → UserPiDurable SQLite DO (PiHarness)
                                                          ├─ Built-in DO workspace store (no Daytona key)
                                                          └─ BYOK Daytona sandbox + persistent volume
  Auth & encrypted BYOK settings → Neon Managed Auth + RLS-protected Neon Postgres
```

- **Local (`@earendil-works/pi-coding-agent`):** Runs directly against your checked-out repository with JSONL sessions under `.fleet/sessions/` and local Pi extensions.
- **Hosted (`@earendil-works/pi-durable` + Cloudflare Agents SDK `PiHarness`):** Runs inside each signed-in user's `UserPiDurable` SQLite Durable Object — owning canonical transcripts, loop settings (compaction, retries, steering/follow-up queues), parked approval and questionnaire signals, non-replayed mutations (`write`, `edit`, `bash`) alongside replay-safe `search` and journaled Code Mode, plus deferred MCP `tool_search` and Workers Wasm image fitting. See [docs/pi-integration.md](docs/pi-integration.md#hosted-runtime-pi-durable).

| Layer               | Technology                                               | Role                                                                                                                         |
| ------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Web app**         | TanStack Start + React 19                                | File-based routes, SSR, streaming NDJSON APIs                                                                                |
| **UI library**      | `@workspace/hax-design`                                  | Chat shell, Settings, side panels, agent-elements, OpenUI renderer                                                           |
| **Protocol**        | `@workspace/pi-protocol`                                 | Browser-safe wire types, Zod schemas, provider catalog, OpenUI prompt                                                        |
| **Agent runtime**   | [Pi](https://pi.dev/) (`pi-coding-agent` / `pi-durable`) | Local JSONL agent loop and hosted Durable Object `PiHarness`                                                                 |
| **Hosting**         | Cloudflare Workers & Durable Objects                     | `fleet-pi-web`, private `fleet-pi-codemode`, per-user `UserPiDurable` SQLite transcripts                                     |
| **Auth & settings** | Neon Managed Auth + Postgres (or local SQLite)           | OAuth identity, RLS-enforced settings and encrypted BYOK credentials on Neon (or local SQLite/file-backed settings and keys) |
| **Sandbox**         | Daytona (optional)                                       | Per-user isolated execution with persistent `agent-workspace/` volume                                                        |

## Project structure

```text
fleet-pi/
├── apps/web/                    # TanStack Start app (local dev + Cloudflare Workers)
│   ├── src/routes/              # File-based pages and /api/* routes
│   ├── src/lib/pi/              # Pi runtime (local runtime/ + hosted durable/)
│   └── e2e/                     # Playwright end-to-end tests
├── packages/
│   ├── hax-design/              # All UI components (fleet-pi, agent-elements, openui)
│   └── pi-protocol/             # Wire protocol types, Zod schemas, provider catalog
├── agent-workspace/             # Repo-local durable workspace (memory, plans, evals, artifacts, pi/)
├── templates/agent-workspace/   # Neutral workspace seed for new hosted user workspaces
├── .pi/                         # Committed Pi extensions and skills
└── docs/                        # Guides, runbooks, ADRs, and generated API/architecture docs
```

## Development

```zsh
pnpm dev              # Local TanStack Start dev server (http://localhost:3000)
pnpm dev:cloudflare   # Local Cloudflare Workers dev (fleet-pi-web + fleet-pi-codemode)
pnpm lint             # Oxlint (via Vite+)
pnpm format:check     # Oxfmt formatting check (run `pnpm format` to write)
pnpm typecheck        # TypeScript type check
pnpm test             # Unit and Workers Durable Object tests
pnpm build            # Production build
pnpm e2e              # Playwright tests
pnpm syncpack         # Dependency version consistency
pnpm knip             # Unused exports and dependencies
```

## Docs

| Document                                           | Description                                                |
| -------------------------------------------------- | ---------------------------------------------------------- |
| [docs/README.md](docs/README.md)                   | Docs hub and recommended reading order                     |
| [docs/quickstart.md](docs/quickstart.md)           | Detailed local setup, provider config, and smoke checks    |
| [docs/agent-workspace.md](docs/agent-workspace.md) | Durable workspace model and DO-to-Daytona handoff          |
| [docs/deployment.md](docs/deployment.md)           | Cloudflare Workers, Neon provisioning, and CI/CD           |
| [docs/security.md](docs/security.md)               | Trust boundaries, auth, RLS, and BYOK credential isolation |
| [docs/architecture.md](docs/architecture.md)       | Generated runtime/component architecture reference         |
| [docs/api.md](docs/api.md)                         | Generated HTTP API contract                                |

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — community standards
- [SECURITY.md](SECURITY.md) — responsible disclosure
- [Issues](https://github.com/Qredence/fleet-pi/issues) — bugs and feature requests

## License

Apache 2.0. See [LICENSE](LICENSE).
