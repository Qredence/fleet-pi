import {
  ChatDeliveryModeSchema,
  ChatPackageSourceSchema,
  ChatPermissionModeSchema,
  ChatThinkingLevelSchema,
  ChatTransportSchema,
  nonEmptyStringSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  z,
} from "./shared"

const MAX_SETTINGS_LIST_ITEMS = 100
const MAX_MCP_SERVERS = 10
const MAX_MCP_HEADERS = 20

const McpHeadersSchema = z
  .record(z.string().min(1).max(128), z.string().max(4096))
  .refine(
    (headers) => Object.keys(headers).length <= MAX_MCP_HEADERS,
    `At most ${MAX_MCP_HEADERS} headers are allowed per MCP server`
  )

const McpServerConfigSchema = z.object({
  name: nonEmptyStringSchema.max(100),
  url: nonEmptyStringSchema.max(2048),
  protocol: z.enum(["auto", "legacy", "2026-07-28"]).optional(),
  headers: McpHeadersSchema.optional(),
})

export const ChatPiSettingsSchema = z
  .object({
    compaction: z.object({
      enabled: z.boolean(),
      reserveTokens: positiveIntSchema,
      keepRecentTokens: positiveIntSchema,
      backgroundTokens: nonNegativeIntSchema.optional(),
    }),
    defaultModel: z.string().max(256).optional(),
    defaultProvider: z.string().max(128).optional(),
    defaultThinkingLevel: ChatThinkingLevelSchema.optional(),
    enableSkillCommands: z.boolean(),
    enabledModels: z
      .array(nonEmptyStringSchema.max(256))
      .max(MAX_SETTINGS_LIST_ITEMS)
      .optional(),
    extensions: z
      .array(nonEmptyStringSchema.max(512))
      .max(MAX_SETTINGS_LIST_ITEMS),
    followUpMode: ChatDeliveryModeSchema,
    packages: z.array(ChatPackageSourceSchema).max(MAX_SETTINGS_LIST_ITEMS),
    permissionMode: ChatPermissionModeSchema.optional(),
    prompts: z
      .array(nonEmptyStringSchema.max(512))
      .max(MAX_SETTINGS_LIST_ITEMS),
    retry: z.object({
      enabled: z.boolean(),
      maxRetries: nonNegativeIntSchema,
      baseDelayMs: nonNegativeIntSchema,
      maxAgentDelayMs: nonNegativeIntSchema.optional(),
    }),
    skills: z.array(nonEmptyStringSchema.max(512)).max(MAX_SETTINGS_LIST_ITEMS),
    steeringMode: ChatDeliveryModeSchema,
    themes: z.array(nonEmptyStringSchema.max(512)).max(MAX_SETTINGS_LIST_ITEMS),
    transport: ChatTransportSchema,
    codemode: z
      .object({
        enabled: z.boolean(),
        inlineBudget: nonNegativeIntSchema.optional(),
      })
      .optional(),
    mcpServers: z.array(McpServerConfigSchema).max(MAX_MCP_SERVERS).optional(),
  })
  .openapi({ description: "Editable Pi settings" })

export const ChatPiSettingsUpdateSchema = z
  .object({
    compaction: ChatPiSettingsSchema.shape.compaction.partial().optional(),
    defaultModel: z.string().max(256).optional(),
    defaultProvider: z.string().max(128).optional(),
    defaultThinkingLevel: ChatThinkingLevelSchema.optional(),
    enableSkillCommands: z.boolean().optional(),
    enabledModels: z
      .array(nonEmptyStringSchema.max(256))
      .max(MAX_SETTINGS_LIST_ITEMS)
      .nullable()
      .optional(),
    extensions: z
      .array(nonEmptyStringSchema.max(512))
      .max(MAX_SETTINGS_LIST_ITEMS)
      .optional(),
    followUpMode: ChatDeliveryModeSchema.optional(),
    packages: z
      .array(ChatPackageSourceSchema)
      .max(MAX_SETTINGS_LIST_ITEMS)
      .optional(),
    permissionMode: ChatPermissionModeSchema.optional(),
    prompts: z
      .array(nonEmptyStringSchema.max(512))
      .max(MAX_SETTINGS_LIST_ITEMS)
      .optional(),
    retry: ChatPiSettingsSchema.shape.retry.partial().optional(),
    skills: z
      .array(nonEmptyStringSchema.max(512))
      .max(MAX_SETTINGS_LIST_ITEMS)
      .optional(),
    steeringMode: ChatDeliveryModeSchema.optional(),
    themes: z
      .array(nonEmptyStringSchema.max(512))
      .max(MAX_SETTINGS_LIST_ITEMS)
      .optional(),
    transport: ChatTransportSchema.optional(),
    codemode: ChatPiSettingsSchema.shape.codemode.optional(),
    mcpServers: ChatPiSettingsSchema.shape.mcpServers.optional(),
  })
  .strict()
  .openapi({ description: "Pi settings update" })

export const ChatSettingsUpdateRequestSchema = z
  .object({
    settings: ChatPiSettingsUpdateSchema,
  })
  .openapi({ description: "Pi settings update request" })

export const ChatSettingsResponseSchema = z
  .object({
    diagnostics: z.array(z.string()),
    effective: ChatPiSettingsSchema,
    project: ChatPiSettingsUpdateSchema,
    projectPath: z.string(),
    updateImpact: z.object({
      newSessionRecommended: z.boolean(),
      resourceReloadRequired: z.boolean(),
    }),
  })
  .openapi({ description: "Pi settings response" })
