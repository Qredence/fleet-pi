import { loadUserProjectSettings } from "@/lib/db/user-settings"

import {
  OCC_CHAT_PROVIDER,
  isEnabledChatModelSelection,
  isOccChatProviderAlias,
  resolveOccChatModelSelection,
} from "../runtime/chat-model-rematch"
import {
  listCustomProviderRegistrations,
  toPiApi,
} from "../runtime/custom-provider-registry"
import { modelIdsForRegistration } from "../runtime/explicit-enabled-model-ids"
import { resolveOpenAiChatCompletionsConfig } from "../runtime/openai-chat-completions-provider"
import { resolveUserProviderSecret } from "../runtime/user-provider-secrets"

import type { DurableAgentModelConfig, DurableModelApi } from "./durable-model"
import type { ChatModelSelection } from "@workspace/pi-protocol/chat-protocol"

const BUILTIN_DURABLE_PROVIDER_ENDPOINTS: Readonly<
  Record<string, { baseUrl: string; api: DurableModelApi } | undefined>
> = {
  anthropic: {
    baseUrl: "https://api.anthropic.com",
    api: "anthropic-messages",
  },
  google: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    api: "google-generative-ai",
  },
  groq: {
    baseUrl: "https://api.groq.com/openai/v1",
    api: "openai-completions",
  },
  mistral: {
    baseUrl: "https://api.mistral.ai/v1",
    api: "openai-completions",
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    api: "openai-responses",
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    api: "openai-completions",
  },
  "vercel-ai-gateway": {
    baseUrl: "https://ai-gateway.vercel.sh/v1",
    api: "openai-completions",
  },
}

export async function resolveDurableAgentModel(
  userId: string | undefined,
  model: ChatModelSelection | undefined
): Promise<DurableAgentModelConfig | undefined> {
  const settings = userId ? await loadUserProjectSettings(userId) : null
  const selection = parseSelection(model) ?? parseDefaultSelection(settings)
  const enabledPatterns = readEnabledModels(settings)

  if (enabledPatterns?.length === 0) return undefined
  const custom = await listCustomProviderRegistrations(userId)
  if (selection) {
    const match = custom.registrations.find(
      (item) => item.id === selection.provider
    )
    if (match) {
      return configFromCustom(match, enabledPatterns, selection.id)
    }

    const builtinEndpoint =
      BUILTIN_DURABLE_PROVIDER_ENDPOINTS[selection.provider]
    if (builtinEndpoint) {
      const apiKey = await resolveUserProviderSecret(userId, selection.provider)
      if (apiKey) {
        if (
          !isEnabledChatModelSelection(
            selection.provider,
            selection.id,
            enabledPatterns
          )
        ) {
          return undefined
        }
        return {
          provider: selection.provider,
          modelId: selection.id,
          apiKey,
          baseUrl: builtinEndpoint.baseUrl,
          api: builtinEndpoint.api,
        }
      }
    }
  }

  const occ = await resolveOpenAiChatCompletionsConfig(userId)
  if (occ) {
    if (
      selection &&
      !isOccChatProviderAlias(selection.provider) &&
      selection.provider !== OCC_CHAT_PROVIDER &&
      !custom.registrations.some((item) => item.id === selection.provider)
    ) {
      return undefined
    }

    const modelId = resolveOccChatModelSelection(
      selection,
      selection
        ? occ.modelIds
        : modelIdsForRegistration(
            occ.modelIds,
            enabledPatterns,
            OCC_CHAT_PROVIDER
          ),
      userId
    )
    if (
      modelId &&
      isEnabledChatModelSelection(OCC_CHAT_PROVIDER, modelId, enabledPatterns)
    ) {
      return {
        provider: OCC_CHAT_PROVIDER,
        modelId,
        apiKey: occ.apiKey,
        baseUrl: occ.baseUrl,
        api: "openai-completions",
      }
    }
    if (selection) return undefined
  }

  if (selection) return undefined
  for (const registration of custom.registrations) {
    const config = configFromCustom(registration, enabledPatterns)
    if (config) return config
  }
  return undefined
}

function readEnabledModels(
  settings: Record<string, unknown> | null
): ReadonlyArray<string> | undefined {
  if (!settings) return undefined
  const enabled = settings.enabledModels
  if (!Array.isArray(enabled)) return undefined
  return enabled.filter((item): item is string => typeof item === "string")
}

function configFromCustom(
  match: {
    id: string
    apiKey: string
    baseUrl: string
    api: Parameters<typeof toPiApi>[0]
    modelIds: Array<string>
  },
  patterns: ReadonlyArray<string> | undefined,
  requestedId?: string
): DurableAgentModelConfig | undefined {
  const ids = modelIdsForRegistration(match.modelIds, patterns, match.id)
  const modelId = requestedId ?? ids.at(0)
  if (!modelId || !ids.includes(modelId)) return undefined
  return {
    provider: match.id,
    modelId,
    apiKey: match.apiKey,
    baseUrl: match.baseUrl,
    api: toDurableApi(toPiApi(match.api)),
  }
}

function toDurableApi(api: string): DurableModelApi {
  switch (api) {
    case "openai-completions":
    case "openai-responses":
    case "anthropic-messages":
    case "google-generative-ai":
      return api
    default:
      return "openai-completions"
  }
}

function parseSelection(
  model: ChatModelSelection | undefined
): { provider: string; id: string } | undefined {
  if (!model) return undefined
  if (typeof model === "string") {
    const slash = model.indexOf("/")
    if (slash <= 0) return undefined
    return { provider: model.slice(0, slash), id: model.slice(slash + 1) }
  }
  if (!model.provider || !model.id) return undefined
  return { provider: model.provider, id: model.id }
}

function parseDefaultSelection(
  settings: Record<string, unknown> | null
): { provider: string; id: string } | undefined {
  if (!settings) return undefined
  const provider =
    typeof settings.defaultProvider === "string"
      ? settings.defaultProvider.trim()
      : ""
  const id =
    typeof settings.defaultModel === "string"
      ? settings.defaultModel.trim()
      : ""
  if (!provider || !id) return undefined
  return { provider, id }
}
