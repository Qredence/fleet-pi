import { createHash } from "node:crypto"

import { defineTool } from "@earendil-works/pi-durable"
import { unsafe } from "@earendil-works/pi-schema"
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/client/validators/cf-worker"

import { hostedMcpHeaders, hostedMcpUrl } from "../runtime/mcp-settings"

import type { McpServerSetting } from "../runtime/mcp-settings"
import type {
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable"

const discoveryTimeoutMs = 8_000
const toolTimeoutMs = 30_000

async function withMcpClient<T>(
  server: McpServerSetting,
  timeout: number,
  signal: AbortSignal | undefined,
  run: (client: Client, signal: AbortSignal) => Promise<T>
): Promise<T> {
  const url = hostedMcpUrl(server)
  const headers = hostedMcpHeaders(server)
  const deadline = AbortSignal.timeout(timeout)
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers },
    fetch: async (input, init) => {
      const response = await fetch(input, {
        ...init,
        redirect: "manual",
        signal: init?.signal
          ? AbortSignal.any([init.signal, requestSignal])
          : requestSignal,
      })
      // Workers require manual handling to keep credentials on the configured endpoint.
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {})
        throw new Error("Hosted MCP request was redirected.")
      }
      return response
    },
  })
  const client = new Client(
    { name: "Fleet Pi", version: "1.0.0" },
    {
      jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      listMaxPages: 8,
      versionNegotiation: {
        mode:
          server.protocol === "2026-07-28"
            ? { pin: server.protocol }
            : (server.protocol ?? "auto"),
      },
    }
  )
  try {
    await client.connect(transport, { signal: requestSignal, timeout })
    return await run(client, requestSignal)
  } finally {
    try {
      if (!requestSignal.aborted) await transport.terminateSession()
    } catch {
      // Servers can close their session themselves or decline DELETE.
    } finally {
      await client.close()
    }
  }
}

function hostedMcpNamespaceName(serverName: string) {
  return (
    serverName
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 47) || "mcp"
  )
}

function hostedMcpToolName(server: McpServerSetting, tool: string) {
  const prefix = (server.name + "_" + tool)
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .slice(0, 47)
  const suffix = createHash("sha256")
    .update(JSON.stringify([server.name, server.url, tool]))
    .digest("hex")
    .slice(0, 10)
  return "mcp_" + prefix + "_" + suffix
}

export async function discoverHostedMcpTools(
  servers: ReadonlyArray<McpServerSetting>
) {
  const results = await Promise.all(
    servers.map(async (server) => {
      try {
        const { tools } = await withMcpClient(
          server,
          discoveryTimeoutMs,
          undefined,
          (client, signal) => client.listTools(undefined, { signal })
        )
        const namespaceName = hostedMcpNamespaceName(server.name)
        return {
          tools: tools.map((tool): ToolRegistration =>
            defineTool({
              name: hostedMcpToolName(server, tool.name),
              description: tool.description ?? server.name + " " + tool.name,
              namespace: {
                name: namespaceName,
                description: `Tools from the ${namespaceName} MCP server.`,
              },
              parameters: unsafe<Record<string, unknown>>(tool.inputSchema),
              // A remote tool can have effects even when its description says read-only.
              replay: "unsafe",
              // The model loads these through tool_search instead of seeing the full list.
              deferred: true,
              async execute(args, _api, context): Promise<ToolExecutionResult> {
                try {
                  const result = await withMcpClient(
                    server,
                    toolTimeoutMs,
                    context.abortSignal,
                    (client, signal) =>
                      client.callTool(
                        { name: tool.name, arguments: args },
                        { signal }
                      )
                  )
                  const text = result.content.flatMap((item) =>
                    item.type === "text" ? [item.text] : []
                  )
                  if (result.structuredContent !== undefined) {
                    text.push(JSON.stringify(result.structuredContent))
                  }
                  const output =
                    text.length > 0
                      ? text.join("\n")
                      : JSON.stringify(result.content)
                  return {
                    output: [{ type: "text", text: output }],
                    isError: result.isError,
                  }
                } catch {
                  return {
                    output: [
                      {
                        type: "text",
                        text: "MCP call failed on " + server.name + ".",
                      },
                    ],
                    isError: true,
                  }
                }
              },
            })
          ),
        }
      } catch {
        return { tools: [], diagnostic: "MCP unavailable: " + server.name }
      }
    })
  )
  const tools = new Map<string, ToolRegistration>()
  for (const result of results) {
    for (const tool of result.tools) {
      if (!tools.has(tool.name)) tools.set(tool.name, tool)
    }
  }
  return {
    tools: [...tools.values()],
    diagnostics: results.flatMap((result) => result.diagnostic ?? []),
  }
}
