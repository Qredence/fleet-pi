# Fleet Pi Quick Start

If you want the overall docs map first, start with [docs/README.md](README.md).

Fleet Pi runs as a standalone local web app with Pi-backed chat.

## Standalone

This is the recommended path for most users.

### Prerequisites

- Node.js 22.18 or newer (or 24.11+ / 26+; `.nvmrc` pins `24.22.2`)
- `pnpm` 11.1.3, matching the pinned `packageManager` field in `package.json`
- An LLM provider for local chat: configure **Settings > Providers** (BYOK) or set
  provider env vars from `.env.example` (for example `OPENAI_CHAT_COMPLETIONS_*`
  or `GEMINI_API_KEY`)

If you already have Corepack available, enable it once so the pinned pnpm
version is used automatically:

```zsh
corepack enable
```

Fleet Pi loads `.env`, then `.env.local` from the repo root (`.env.local` wins).

On **public production** (`https://pi.qredence.ai`) with Neon Managed Auth
(OAuth-only), chat runs **BYOK-only** (`preview.aiGateway: false` in
`neon.ts`). When `preview.aiGateway` is enabled in a preview or private deploy (and
`NEON_AI_GATEWAY_*` secrets are injected via `neon deploy` / preview secrets),
authenticated chat without an overriding OpenAI Chat Completions BYOK
configuration defaults to **Neon AI Gateway** models (`qwen35-122b-a10b`,
`gpt-oss-120b`). Users can add BYOK providers in Settings and explicitly select
their BYOK models in **Settings → LLM Models**.

`agent-workspace/` is the canonical durable adaptive state. Durable memory,
plans, workspace-installed Pi resources, and other adaptive artifacts belong in
reviewable workspace files; `agent-workspace/indexes/` is reserved for
non-canonical projection data, and `.pi/settings.json` remains the
compatibility bridge.

### 1. Install dependencies

```zsh
# from repo root
pnpm install
```

### 2. Configure a provider (optional `.env`)

Copying `.env.example` to `.env` is **optional** if you configure your provider
in **Settings → Providers** after `pnpm dev` — saving in Settings writes
`.env.local` (or `.fleet/providers.anonymous.json`) and hot-reloads in memory
without restarting Vite. Copy `.env.example` only if you prefer setting
environment variables beforehand:

```zsh
# from repo root
cp .env.example .env
```

`apps/web/vite.config.ts` loads `.env`, then `.env.local` from the repo root for
server-side routes (`.env.local` wins).

The checked-in example only includes public-safe knobs. Typical local choices:

- Add an LLM provider in **Settings > Providers** after `pnpm dev`, or
- Set `OPENAI_CHAT_COMPLETIONS_{API_KEY,BASE_URL,MODEL}` in `.env` for OCC BYOK, or
- Set `GEMINI_API_KEY` for Pi's `google` provider
- Leave `PI_AGENT_DIR` unset unless you intentionally want a non-default Pi
  agent resource directory

> **`OPENAI_API_KEY` vs `OPENAI_CHAT_COMPLETIONS_*`.** `OPENAI_API_KEY` backs Pi's
> built-in `openai` provider and is always sent to `https://api.openai.com/v1`;
> `OPENAI_BASE_URL` and `OPENAI_MODEL` are ignored. To use a gateway or any
> OpenAI-compatible endpoint (for example Command, OpenRouter or a self-hosted
> server), set all three `OPENAI_CHAT_COMPLETIONS_{API_KEY,BASE_URL,MODEL}`
> instead. The base URL must be `https` (`http://localhost` is allowed in local
> dev only) and must not point at a private host; a trailing `/chat/completions` is
> normalized away. Only the configured model id is registered, under provider
> `openai-chat-completions`. To make it the default, choose it in
> **Settings > LLM Models** (this writes `defaultProvider: "openai-chat-completions"`
> and `defaultModel` to Pi settings). If your Pi settings restrict
> `enabledModels`, include `openai-chat-completions/<model-id>` so it shows in
> the chat model picker.
>
> These env vars are for local (non-deployed) runs. Deployed chat surfaces
> (Cloudflare Workers) never use the env API key: each signed-in user adds the
> provider under **Settings > Providers** (API key, base URL and model are
> stored encrypted in `pi_user_providers`); without a saved OpenAI Chat
> Completions BYOK configuration, when `NEON_AI_GATEWAY_*` is configured
> (optional preview/private deploys; disabled in public BYOK-only production),
> the Neon AI Gateway backs the `openai-chat-completions` slot.
> Locally, signed-in accounts backed
> by the chat database (`FLEET_PI_CHAT_DATABASE_URL`) also prefer values saved
> in Settings over the env vars.

### 3. Start the app

```zsh
# from repo root
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000).

If you skipped `.env`, open **Settings → Providers** (or type `/settings`) to
add a provider key, then enable and select a model in **Settings → LLM Models**
(or `/models`; switch models later with `/model`).

### 4. Smoke check

In a second terminal:

```zsh
# from repo root
curl http://localhost:3000/api/health
```

Expected response:

```json
{ "status": "ok" }
```

Then send a simple prompt like `read package.json` in the chat UI and confirm
that a Read tool card appears.

### Deployed smoke

- **Public production (`https://pi.qredence.ai`, BYOK-only):** Sign in with
  OAuth, add a provider key in **Settings → Providers**, select a model in
  **Settings → LLM Models**, and send a chat turn to verify streaming renders.
- **Preview or private deploys with `preview.aiGateway: true`:** After
  `pnpm neon:deploy` with Gateway enabled and Managed Auth configured, sign in
  with an account that has no saved OpenAI Chat Completions BYOK configuration
  and has both Gateway models allowed in `enabledModels`, confirm
  **Settings > LLM Models** lists `qwen35-122b-a10b` and `gpt-oss-120b`, and
  send one chat turn on each model to verify the transcript renders.

### What "standalone" means here

Standalone does **not** mean "without Pi" or "without an LLM provider."

It means:

- you run Fleet Pi locally as a normal pnpm web app
- the bundled Pi runtime powers chat and tool execution
- local chat needs a configured provider (Settings BYOK or env); deployed
  authenticated chat uses per-user BYOK providers in public production (or
  optional Neon AI Gateway when enabled)

## Useful commands

```zsh
# from repo root
pnpm dev
pnpm dev:cloudflare
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm --filter web test
pnpm e2e
pnpm generate:docs
pnpm validate-agents-md
```

## Next reads

- [Agent Workspace](agent-workspace.md) for the durable workspace model
- [Adaptive Workspace Contract](adaptive-workspace.md) for the canonical
  storage boundary
