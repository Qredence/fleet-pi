import { defineExtension, defineTool } from "@earendil-works/pi-durable"
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode"
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit"
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search"
import { Type } from "typebox"

import { selectHostedExtensions } from "@workspace/pi-protocol/hosted-resources"

import { readMcpServers, type McpServerSetting } from "../runtime/mcp-settings"

import { discoverHostedMcpTools } from "./durable-mcp"
import {
  createHostedCodingTools,
  createHostedMutationTools,
  createHostedQuestionnaireTool,
  createHostedSearchTool,
} from "./hosted-coding-tools"
import { createHostedExecutionEnv } from "./hosted-sandbox-env"
import { hostedToolGateExtension } from "./hosted-tool-gate"
import { hostedToolAllowed } from "./hosted-tool-registry"
import {
  createHostedWorkspaceContext,
  expandHostedPromptTemplate,
  hostedWorkspaceReader,
} from "./hosted-workspace-context"

import type { PlanModeState } from "../plan-state"
import type { HostedSandboxPort } from "./hosted-sandbox-env"
import type { HostedWorkspaceContext } from "./hosted-workspace-context"
import type { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable"
import type {
  AgentChange,
  Extension,
  Registry,
  ToolRegistration,
} from "@earendil-works/pi-durable"
import type {
  ChatMode,
  ChatPermissionMode,
} from "@workspace/pi-protocol/chat-protocol"

export async function registerHostedTurn(
  registry: Registry,
  input: {
    port: HostedSandboxPort
    mode: ChatMode
    getPermissionMode?: () => ChatPermissionMode
    canExec: boolean
    prompt: string
    project: Record<string, unknown> | null
    sandbox?: RemoteCodemodeSandbox
    /** Servers admitted with this turn. Absent only for an in-flight record. */
    mcpServers?: Array<McpServerSetting>
    /** Active conversation plan state (Plan mode or Plan execution). */
    planState?: PlanModeState
    /** Retained workspace context to reuse snapshot across turns. */
    workspaceContext?: HostedWorkspaceContext
  }
) {
  const { port, mode, canExec, project, sandbox } = input
  const reader = hostedWorkspaceReader(port)
  const workspace =
    input.workspaceContext ?? createHostedWorkspaceContext(reader)
  if (input.workspaceContext) {
    workspace.setReader(reader)
  }
  const expandedPrompt = await expandHostedPromptTemplate(input.prompt, reader)
  const stock = await createHostedCodingTools()
  const mutations = createHostedMutationTools({
    write: stock.write,
    edit: stock.edit,
    bash: stock.bash,
    onWrite: workspace.noteWrite,
    onShell: workspace.noteShell,
  })
  const offered: Array<ToolRegistration> = [stock.read]
  if (mode === "plan") offered.push(createHostedSearchTool())
  if (hostedToolAllowed("write", mode)) {
    offered.push(mutations.write, mutations.edit)
  }
  if (canExec && hostedToolAllowed("bash", mode)) {
    offered.push(mutations.bash)
  }
  offered.push(createHostedQuestionnaireTool())
  const enabled = selectHostedExtensions(
    Array.isArray(project?.extensions)
      ? project.extensions.filter(
          (name): name is string => typeof name === "string"
        )
      : []
  )
  if (mode !== "plan" && enabled.enabled.includes("workspace-status")) {
    offered.push(
      defineTool({
        name: "workspace_status",
        description: "Report which workspace store is active.",
        parameters: Type.Object({}),
        execute: async () => ({
          output: [
            {
              type: "text",
              text: canExec ? "Daytona volume" : "Durable Object workspace",
            },
          ],
        }),
      })
    )
  }
  const fleetTools = offered.filter(
    (tool) =>
      hostedToolAllowed(tool.name, mode) && (canExec || tool.name !== "bash")
  )
  const sandboxExtension = defineExtension({
    name: "hosted-sandbox",
    tools: fleetTools,
  })
  const gate = hostedToolGateExtension(mode, input.getPermissionMode)
  const extensions: Array<Extension> = [
    gate,
    sandboxExtension,
    workspace.extension,
  ]
  registry.install(gate)
  registry.install(sandboxExtension)
  registry.install(workspace.extension)
  if (stock.images) {
    const fit = createFitImagesExtension(stock.images)
    registry.install(fit)
    extensions.push(fit)
  }

  const diagnostics: Array<string> = []
  const mcpServers =
    mode === "agent"
      ? (input.mcpServers ?? readMcpServers(project?.mcpServers))
      : undefined
  const mcp = mcpServers?.length
    ? await discoverHostedMcpTools(mcpServers)
    : undefined
  const mcpTools = withoutReservedHostedTools(mcp?.tools ?? [], diagnostics)
  const mcpExtension = defineExtension({
    name: "hosted-mcp",
    tools: mcpTools,
  })
  registry.install(mcpExtension)
  extensions.push(mcpExtension)
  if (mcp) diagnostics.push(...mcp.diagnostics)
  const offer: Array<ToolRegistration> = [...fleetTools]
  if (mcpTools.length > 0) {
    offer.push(...mcpTools)
    const toolSearch = createToolSearchExtension()
    registry.install(toolSearch)
    extensions.push(toolSearch)
    offer.push(...(toolSearch.tools ?? []))
  }

  const settings = project?.codemode as
    | { enabled?: boolean; inlineBudget?: number }
    | undefined
  if (mode !== "plan" && settings?.enabled === true) {
    if (sandbox) {
      const code = createCodemodeExtension({
        sandbox,
        inlineBudget: settings.inlineBudget,
        models: false,
      })
      registry.install(code)
      extensions.push(code)
      offer.push(...(code.tools ?? []))
    } else {
      diagnostics.push("Code Mode sandbox is unavailable.")
    }
  }

  workspace.beginTurn(expandedPrompt, {
    mode,
    planState: input.planState,
    allowedTools: offer.map((tool) => tool.name),
  })

  return {
    agent: {
      extensions,
      tools: offer,
      // Deferred MCP tools stay hidden until tool_search loads them.
      modelTools: null,
    } satisfies AgentChange,
    environment: createHostedExecutionEnv("hosted-workspace", port),
    diagnostics,
    workspace,
    expandPrompt: (prompt: string) =>
      prompt === input.prompt
        ? Promise.resolve(expandedPrompt)
        : expandHostedPromptTemplate(prompt, reader),
  }
}

const reservedHostedTools = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "search",
  "questionnaire",
])

/** Drops MCP tools that would replace a hosted coding tool of the same name. */
export function withoutReservedHostedTools(
  tools: ReadonlyArray<ToolRegistration>,
  diagnostics: Array<string>
) {
  const kept: Array<ToolRegistration> = []
  for (const tool of tools) {
    if (reservedHostedTools.has(tool.name)) {
      diagnostics.push(
        `Skipped MCP tool ${tool.name} because it replaces a hosted tool.`
      )
      continue
    }
    kept.push(tool)
  }
  return kept
}
