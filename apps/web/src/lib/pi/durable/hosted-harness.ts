import { defineExtension, defineTool } from "@earendil-works/pi-durable"
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode"
import { Type } from "typebox"

import { readMcpServers, type McpServerSetting } from "../runtime/mcp-settings"

import { discoverHostedMcpTools } from "./durable-mcp"
import { selectHostedExtensions } from "./hosted-extensions"
import { createHostedExecutionEnv } from "./hosted-sandbox-env"
import {
  hostedBashBlock,
  hostedPathBlock,
  hostedToolAllowed,
  hostedWriteBlock,
} from "./hosted-tool-registry"
import {
  createHostedWorkspaceContext,
  expandHostedPromptTemplate,
  hostedWorkspaceReader,
} from "./hosted-workspace-context"

import type { HostedSandboxPort } from "./hosted-sandbox-env"
import type { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable"
import type {
  AgentChange,
  Registry,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable"
import type { ChatMode } from "@workspace/pi-protocol/chat-protocol"

function blocked(text: string): ToolExecutionResult {
  return { output: [{ type: "text", text }], isError: true }
}

function requireEnv(api: ToolExecutionApi) {
  if (!api.env) throw new Error("Pi Durable harness tool has no execution env")
  return api.env
}

function sandboxTools(
  mode: ChatMode,
  onWrite: (path: string) => void = () => undefined,
  onShell: (command: string) => void = () => undefined
) {
  const read = defineTool({
    name: "read",
    description: "Read a file in the user sandbox.",
    replay: "safe",
    parameters: Type.Object({ path: Type.String() }),
    execute: async (args: { path: string }, api: ToolExecutionApi, context) => {
      const pathBlock = hostedPathBlock(args.path)
      if (pathBlock) return blocked(pathBlock)
      const text = await requireEnv(api).readTextFile(args.path, context)
      if (!text.ok) throw new Error(text.error.message)
      return { output: [{ type: "text" as const, text: text.value }] }
    },
  })
  const search = defineTool({
    name: "search",
    description: "Search a file in the user sandbox.",
    replay: "safe",
    parameters: Type.Object({
      path: Type.String(),
      pattern: Type.Optional(Type.String()),
    }),
    execute: async (
      args: { path: string; pattern?: string },
      api: ToolExecutionApi,
      context
    ) => {
      const pathBlock = hostedPathBlock(args.path)
      if (pathBlock) return blocked(pathBlock)
      const text = await requireEnv(api).readTextFile(args.path, context)
      if (!text.ok) throw new Error(text.error.message)
      if (!args.pattern) {
        return { output: [{ type: "text" as const, text: text.value }] }
      }
      const needle = args.pattern.toLowerCase()
      const matches = text.value
        .split("\n")
        .flatMap((line, idx) =>
          line.toLowerCase().includes(needle) ? [`${idx + 1}:${line}`] : []
        )
      return {
        output: [{ type: "text" as const, text: matches.join("\n") }],
      }
    },
  })
  const write = defineTool({
    name: "write",
    description: "Write a file in the user sandbox.",
    parameters: Type.Object({
      path: Type.String(),
      content: Type.String(),
      rationale: Type.Optional(Type.String()),
      confirm: Type.Optional(Type.Boolean()),
    }),
    execute: async (
      args: {
        path: string
        content: string
        rationale?: string
        confirm?: boolean
      },
      api: ToolExecutionApi,
      context
    ) => {
      const block = hostedWriteBlock(
        mode,
        args.path,
        args.confirm,
        args.rationale
      )
      if (block) return blocked(block)
      const written = await requireEnv(api).writeFile(
        args.path,
        args.content,
        context
      )
      if (!written.ok) throw new Error(written.error.message)
      onWrite(args.path)
      return { output: [{ type: "text" as const, text: "wrote" }] }
    },
  })
  const edit = defineTool({
    name: "edit",
    description: "Edit a file in the user sandbox.",
    parameters: Type.Object({
      path: Type.String(),
      content: Type.Optional(Type.String()),
      oldText: Type.Optional(Type.String()),
      newText: Type.Optional(Type.String()),
      edits: Type.Optional(
        Type.Array(
          Type.Object({
            oldText: Type.String(),
            newText: Type.String(),
          })
        )
      ),
      rationale: Type.Optional(Type.String()),
      confirm: Type.Optional(Type.Boolean()),
    }),
    execute: async (
      args: {
        path: string
        content?: string
        oldText?: string
        newText?: string
        edits?: Array<{ oldText: string; newText: string }>
        rationale?: string
        confirm?: boolean
      },
      api: ToolExecutionApi,
      context
    ) => {
      const block = hostedWriteBlock(
        mode,
        args.path,
        args.confirm,
        args.rationale
      )
      if (block) return blocked(block)
      const env = requireEnv(api)
      const replacements =
        args.edits ??
        (args.oldText !== undefined
          ? [{ oldText: args.oldText, newText: args.newText ?? "" }]
          : undefined)
      let nextContent: string
      if (replacements && replacements.length > 0) {
        const current = await env.readTextFile(args.path, context)
        if (!current.ok) throw new Error(current.error.message)
        nextContent = current.value
        for (const item of replacements) {
          if (!nextContent.includes(item.oldText)) {
            throw new Error(
              `Could not find oldText in ${args.path}: ${item.oldText.slice(0, 80)}`
            )
          }
          nextContent = nextContent.replace(item.oldText, () => item.newText)
        }
      } else {
        if (args.content === undefined) {
          throw new Error(
            `Edit tool requires content, oldText, or non-empty edits for ${args.path}`
          )
        }
        nextContent = args.content
      }
      const written = await env.writeFile(args.path, nextContent, context)
      if (!written.ok) throw new Error(written.error.message)
      onWrite(args.path)
      return { output: [{ type: "text" as const, text: "edited" }] }
    },
  })
  const bash = defineTool({
    name: "bash",
    description: "Run a command in the user sandbox.",
    parameters: Type.Object({
      command: Type.String(),
      confirm: Type.Optional(Type.Boolean()),
    }),
    execute: async (
      args: { command: string; confirm?: boolean },
      api: ToolExecutionApi,
      context
    ) => {
      const block = hostedBashBlock(mode, args.command, args.confirm)
      if (block) return blocked(block)
      let output = ""
      // Commands can rewrite rendered files even if they fail part way.
      const result = await requireEnv(api)
        .exec(
          args.command,
          {
            onOutput: (text) => {
              output += text
            },
          },
          context
        )
        .finally(() => onShell(args.command))
      if (!result.ok) throw new Error(result.error.message)
      return { output: [{ type: "text" as const, text: output }] }
    },
  })
  return [read, search, write, edit, bash]
}

export async function registerHostedTurn(
  registry: Registry,
  input: {
    port: HostedSandboxPort
    mode: ChatMode
    canExec: boolean
    prompt: string
    project: Record<string, unknown> | null
    sandbox?: RemoteCodemodeSandbox
    /** Servers admitted with this turn. Absent only for an in-flight record. */
    mcpServers?: Array<McpServerSetting>
  }
) {
  const { port, mode, canExec, project, sandbox } = input
  const reader = hostedWorkspaceReader(port)
  const workspace = createHostedWorkspaceContext(reader)
  const expandedPrompt = await expandHostedPromptTemplate(input.prompt, reader)
  workspace.beginTurn(expandedPrompt)
  const tools: Array<ToolRegistration> = sandboxTools(
    mode,
    workspace.noteWrite,
    workspace.noteShell
  ).filter(
    (tool) =>
      hostedToolAllowed(tool.name, mode) && (canExec || tool.name !== "bash")
  )
  const enabled = selectHostedExtensions(
    Array.isArray(project?.extensions)
      ? project.extensions.filter(
          (name): name is string => typeof name === "string"
        )
      : []
  )
  if (mode !== "plan" && enabled.enabled.includes("workspace-status")) {
    tools.push(
      defineTool({
        name: "workspace_status",
        description: "Report which workspace is active.",
        parameters: Type.Object({}),
        execute: async () => ({
          output: [
            {
              type: "text",
              text: canExec ? "Daytona workspace" : "Built-in workspace",
            },
          ],
        }),
      })
    )
  }
  const workspaceExtension = defineExtension({ name: "hosted-sandbox", tools })
  const extensions = [workspaceExtension, workspace.extension]
  registry.install(workspaceExtension)
  registry.install(workspace.extension)

  const diagnostics: Array<string> = []
  const mcpServers =
    mode === "agent"
      ? (input.mcpServers ?? readMcpServers(project?.mcpServers))
      : undefined
  const mcp = mcpServers?.length
    ? await discoverHostedMcpTools(mcpServers)
    : undefined
  const mcpExtension = defineExtension({
    name: "hosted-mcp",
    tools: mcp?.tools ?? [],
  })
  registry.install(mcpExtension)
  extensions.push(mcpExtension)
  if (mcp) diagnostics.push(...mcp.diagnostics)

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
    } else {
      diagnostics.push("Code Mode sandbox is unavailable.")
    }
  }

  return {
    agent: {
      extensions,
      tools: extensions.flatMap((extension) => extension.tools ?? []),
      // A prior tool allowlist must not suppress tools enabled for this turn.
      modelTools: null,
    } satisfies AgentChange,
    environment: createHostedExecutionEnv("hosted-workspace", port),
    diagnostics,
    expandPrompt: (prompt: string) =>
      prompt === input.prompt
        ? Promise.resolve(expandedPrompt)
        : expandHostedPromptTemplate(prompt, reader),
  }
}
