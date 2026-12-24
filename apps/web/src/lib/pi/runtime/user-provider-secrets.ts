import { isChatDatabaseConfigured } from "@/lib/db/chat-db-config"
import { loadDecryptedUserProviderSecrets } from "@/lib/db/user-providers"
import { isHostedDeployment } from "@/lib/deployment/environment"
import { isEnvVarConfigured } from "@/lib/env-manager"
import { requestScoped } from "@/lib/runtime/request-scope"
import {
  INFRA_PROVIDER_IDS,
  KNOWN_PROVIDERS,
  LLM_PROVIDER_ENV_SCRUB_IDS,
  OPENAI_CHAT_COMPLETIONS_BASE_URL_PROVIDER_ID,
  OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID,
  OPENAI_CHAT_COMPLETIONS_PROVIDER_ID,
} from "@workspace/pi-protocol/provider-catalog"

import { isDeployedChatRuntimeSurface } from "./deployed-chat-runtime"
import {
  isLegacyFleetOccModelId,
  resolveNeonAiGatewayConfig,
} from "./neon-ai-gateway"

const INFRA_PROVIDER_ID_SET = new Set<string>(INFRA_PROVIDER_IDS)
const USER_PROVIDER_SECRETS_CACHE_KEY = Symbol(
  "fleet-pi.user-provider-secrets-snapshot"
)

/**
 * The reserved OpenAI Chat Completions slot and its companion base-url/model
 * rows. Together they form the OCC BYOK triple saved through Settings.
 */
const OCC_TRIPLE_PROVIDER_IDS = new Set<string>([
  OPENAI_CHAT_COMPLETIONS_PROVIDER_ID,
  OPENAI_CHAT_COMPLETIONS_BASE_URL_PROVIDER_ID,
  OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID,
])

function readEnvLlmProviderSecrets(): Map<string, string> {
  const secrets = new Map<string, string>()
  for (const providerId of LLM_PROVIDER_ENV_SCRUB_IDS) {
    const provider = KNOWN_PROVIDERS.find((entry) => entry.id === providerId)
    if (!provider) continue
    if (isEnvVarConfigured(provider.envVarName)) {
      secrets.set(providerId, process.env[provider.envVarName]!)
    }
  }
  return secrets
}

function shouldLoadUserByokFromDatabase() {
  return isDeployedChatRuntimeSurface()
}

function getRequestSecretsCache():
  | Map<string, Promise<Map<string, string>>>
  | undefined {
  return requestScoped(
    USER_PROVIDER_SECRETS_CACHE_KEY,
    () => new Map<string, Promise<Map<string, string>>>()
  )
}

/**
 * Loads all decrypted provider secrets for `userId` in a single Postgres
 * transaction and caches the snapshot for the remainder of the Worker request
 * scope so multiple callers share one DB round-trip.
 */
export function loadUserProviderSecretsSnapshot(
  userId: string | undefined
): Promise<Map<string, string>> {
  if (!userId) return Promise.resolve(new Map())
  const cache = getRequestSecretsCache()
  if (cache) {
    const existing = cache.get(userId)
    if (existing) return existing
    const pending = loadDecryptedUserProviderSecrets(userId).catch(
      (error: unknown) => {
        if (cache.get(userId) === pending) {
          cache.delete(userId)
        }
        throw error
      }
    )
    cache.set(userId, pending)
    return pending
  }
  return loadDecryptedUserProviderSecrets(userId)
}

/** Drops cached provider secrets for the current request scope after mutations. */
export function invalidateUserProviderSecretsCache(userId?: string): void {
  const cache = getRequestSecretsCache()
  if (!cache) return
  if (userId === undefined) {
    cache.clear()
    return
  }
  cache.delete(userId)
}

/**
 * Local dev accounts backed by the chat database: a signed-in user on a
 * machine with `FLEET_PI_CHAT_DATABASE_URL`. Mirrors `useLocalProviderStore`
 * (custom provider instances) so BYOK rows the user saved through Settings
 * drive the runtime locally instead of being ignored in favor of env vars.
 */
export function isLocalDbBackedUser(userId: string | undefined): boolean {
  return (
    !isDeployedChatRuntimeSurface() &&
    Boolean(userId) &&
    isChatDatabaseConfigured()
  )
}

/**
 * True when the user saved a complete OpenAI Chat Completions BYOK triple
 * (apiKey + baseUrl + model) in `pi_user_providers`. Explicit user
 * configuration wins over the platform Neon AI Gateway default: it keeps the
 * legacy OCC settings migration from silently dropping the user's own model.
 */
export async function hasExplicitOccByok(
  userId: string | undefined
): Promise<boolean> {
  if (!userId) return false
  const snapshot = await loadUserProviderSecretsSnapshot(userId)
  return (
    snapshot.has(OPENAI_CHAT_COMPLETIONS_PROVIDER_ID) &&
    snapshot.has(OPENAI_CHAT_COMPLETIONS_BASE_URL_PROVIDER_ID) &&
    snapshot.has(OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID)
  )
}

function stripLegacyOccByokWhenGatewayActive(
  userId: string | undefined,
  secrets: Map<string, string>,
  modelId: string | undefined
) {
  if (!userId || !resolveNeonAiGatewayConfig(userId)) {
    return secrets
  }

  if (
    !secrets.has(OPENAI_CHAT_COMPLETIONS_PROVIDER_ID) ||
    !modelId ||
    !isLegacyFleetOccModelId(modelId)
  ) {
    return secrets
  }

  // A complete explicit BYOK triple is deliberate user configuration (added
  // through Settings against a live OpenAI-compatible endpoint) and must
  // survive; only partial/legacy leftovers are stripped so the platform
  // Gateway default applies.
  if (
    secrets.has(OPENAI_CHAT_COMPLETIONS_BASE_URL_PROVIDER_ID) &&
    secrets.has(OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID)
  ) {
    return secrets
  }

  const next = new Map(secrets)
  next.delete(OPENAI_CHAT_COMPLETIONS_PROVIDER_ID)
  next.delete(OPENAI_CHAT_COMPLETIONS_BASE_URL_PROVIDER_ID)
  next.delete(OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID)
  return next
}

function llmSecretsFromSnapshot(
  userId: string | undefined,
  snapshot: ReadonlyMap<string, string>
): Map<string, string> {
  const secrets = new Map<string, string>()
  for (const [providerId, apiKey] of snapshot) {
    if (!INFRA_PROVIDER_ID_SET.has(providerId)) {
      secrets.set(providerId, apiKey)
    }
  }
  return stripLegacyOccByokWhenGatewayActive(
    userId,
    secrets,
    secrets.get(OPENAI_CHAT_COMPLETIONS_MODEL_PROVIDER_ID)
  )
}

/**
 * On Cloudflare: only the signed-in user's BYOK rows (never org env).
 * Cloudflare chat runtime: same — platform Gateway + user BYOK only.
 * Local/dev: project env LLM keys.
 */
export async function loadLlmProviderSecrets(
  userId: string | undefined
): Promise<Map<string, string>> {
  if (shouldLoadUserByokFromDatabase()) {
    if (!userId) return new Map()
    const snapshot = await loadUserProviderSecretsSnapshot(userId)
    return llmSecretsFromSnapshot(userId, snapshot)
  }

  return readEnvLlmProviderSecrets()
}

/**
 * Resolves a batch of provider secrets for `userId` with at most one database
 * round-trip (and zero extra queries when already cached in the request scope).
 */
export async function resolveUserProviderSecrets(
  userId: string | undefined,
  providerIds: ReadonlyArray<string>
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>()
  if (providerIds.length === 0) return resolved

  const deployedDb = shouldLoadUserByokFromDatabase()
  const localDbUser = isLocalDbBackedUser(userId)
  const needsDbSnapshot =
    Boolean(userId) &&
    (deployedDb ||
      (localDbUser &&
        providerIds.some((id) => OCC_TRIPLE_PROVIDER_IDS.has(id))))

  const dbSnapshot = needsDbSnapshot
    ? await loadUserProviderSecretsSnapshot(userId)
    : undefined
  const llmSecrets =
    deployedDb && dbSnapshot
      ? llmSecretsFromSnapshot(userId, dbSnapshot)
      : undefined
  let envLlmSecrets: Map<string, string> | undefined

  for (const providerId of providerIds) {
    const provider = KNOWN_PROVIDERS.find((entry) => entry.id === providerId)
    if (!provider) {
      if (deployedDb && dbSnapshot && !INFRA_PROVIDER_ID_SET.has(providerId)) {
        const value = dbSnapshot.get(providerId)
        if (value) resolved.set(providerId, value)
      }
      continue
    }

    // DB-backed local accounts: prefer the BYOK rows the user saved through
    // Settings over env fallbacks for the reserved OCC slot, so a provider added
    // in the UI drives the runtime in local dev (same source of truth as the
    // deployed surfaces). Scoped to the OCC triple only; other LLM providers
    // keep the env-first behavior locally.
    if (OCC_TRIPLE_PROVIDER_IDS.has(providerId) && localDbUser && dbSnapshot) {
      const saved = dbSnapshot.get(providerId)
      if (saved) {
        resolved.set(providerId, saved)
        continue
      }
    }

    if (LLM_PROVIDER_ENV_SCRUB_IDS.includes(providerId)) {
      if (deployedDb) {
        const value = llmSecrets?.get(providerId)
        if (value) resolved.set(providerId, value)
      } else {
        envLlmSecrets ??= readEnvLlmProviderSecrets()
        const value = envLlmSecrets.get(providerId)
        if (value) resolved.set(providerId, value)
      }
      continue
    }

    if (deployedDb) {
      const value = dbSnapshot?.get(providerId)
      if (value) resolved.set(providerId, value)
      continue
    }

    if (isEnvVarConfigured(provider.envVarName)) {
      resolved.set(providerId, process.env[provider.envVarName]!)
    }
  }

  return resolved
}

export async function resolveUserProviderSecret(
  userId: string | undefined,
  providerId: string
): Promise<string | undefined> {
  return (await resolveUserProviderSecrets(userId, [providerId])).get(
    providerId
  )
}

export async function resolveUserDaytonaApiKey(
  userId: string | undefined
): Promise<string | undefined> {
  return resolveUserProviderSecret(userId, "daytona")
}

/**
 * Resolve the Daytona API key for a user sandbox/runtime.
 * On Cloudflare: BYOK only (`daytona` in `pi_user_providers`). Never org keys.
 * Local/dev: BYOK when present, else `DAYTONA_API_KEY`. `ORG_DAYTONA_API_KEY`
 * is never used for end-user sandboxes.
 */
export async function resolveDaytonaRuntimeApiKey(
  userId: string | undefined
): Promise<string | undefined> {
  if (userId) {
    const fromUserStore = await resolveUserDaytonaApiKey(userId)
    if (fromUserStore) return fromUserStore
  }
  if (hostedEndUserSandboxRequiresByok()) return undefined
  return process.env.DAYTONA_API_KEY
}

/** Cloudflare Workers never use an org Daytona key. */
export function hostedEndUserSandboxRequiresByok() {
  return isHostedDeployment()
}
