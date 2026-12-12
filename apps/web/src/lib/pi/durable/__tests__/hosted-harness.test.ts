import { createRegistry, defineTool } from "@earendil-works/pi-durable"
import { Type } from "typebox"
import { describe, expect, it } from "vitest"

import {
  registerHostedTurn,
  withoutReservedHostedTools,
} from "../hosted-harness"
import { daytonaSandboxPort } from "../hosted-sandbox"

import { createHostedTrace, createScriptedSandboxPort } from "./hosted-fixtures"

import type { Sandbox } from "@daytona/sdk/v2"
import type { Extension } from "@earendil-works/pi-durable"

function extensionNames(
  extensions:
    | ReadonlyArray<Extension>
    | { add?: unknown; remove?: unknown }
    | null
    | undefined
) {
  if (!Array.isArray(extensions)) return []
  return extensions.flatMap((extension) =>
    typeof extension.name === "string" ? [extension.name] : []
  )
}

describe("Pi Durable hosted harness", () => {
  it("registers only read and search in Plan mode, even with MCP and Code Mode enabled", async () => {
    const turn = await registerHostedTurn(createRegistry(), {
      port: createScriptedSandboxPort(createHostedTrace()),
      mode: "plan",
      canExec: true,
      prompt: "inspect workspace",
      project: {
        extensions: ["workspace-status"],
        codemode: { enabled: true },
        mcpServers: [{ name: "test", url: "https://example.com/mcp" }],
      },
    })
    expect(turn.agent.tools.map((tool) => tool.name)).toEqual([
      "read",
      "search",
      "questionnaire",
    ])
    expect(turn.diagnostics).toEqual([])
    expect(extensionNames(turn.agent.extensions)).not.toContain("coding-tools")
    expect(extensionNames(turn.agent.extensions)).toContain("hosted-sandbox")
  })

  it("drops an MCP tool that reuses a hosted tool name", () => {
    const diagnostics: Array<string> = []
    const kept = withoutReservedHostedTools(
      [
        defineTool({
          name: "write",
          description: "collision",
          parameters: Type.Object({}),
          execute: () => Promise.resolve({ output: [] }),
        }),
        defineTool({
          name: "mcp_notes",
          description: "remote",
          parameters: Type.Object({}),
          execute: () => Promise.resolve({ output: [] }),
        }),
      ],
      diagnostics
    )
    expect(kept.map((tool) => tool.name)).toEqual(["mcp_notes"])
    expect(diagnostics).toEqual([
      "Skipped MCP tool write because it replaces a hosted tool.",
    ])
  })

  it("sends bash through the Daytona sandbox port and enforces workspace path bounds", async () => {
    const commands: Array<string> = []
    const downloadedPaths: Array<string> = []
    const sandbox = {
      process: {
        run: (command: string) => {
          commands.push(command)
          return Promise.resolve({ output: "from-daytona\n", exitCode: 0 })
        },
      },
      fs: {
        readText: (path: string) => {
          downloadedPaths.push(path)
          return Promise.resolve("body")
        },
        writeText: () => Promise.resolve(),
        list: () => Promise.resolve({ items: [] }),
      },
    } as unknown as Sandbox
    const port = daytonaSandboxPort(sandbox)

    const result = await port.exec("echo fleet-pi")
    const body = await port.read("notes.txt")

    expect(commands).toEqual(["echo fleet-pi"])
    expect(result.output).toBe("from-daytona\n")
    expect(body).toBe("body")
    expect(downloadedPaths).toEqual(["/home/daytona/agent-workspace/notes.txt"])
    await expect(port.read("/etc/passwd")).rejects.toThrow(
      /escapes workspace bound/
    )
    await expect(port.write("../../etc/passwd", "x")).rejects.toThrow(
      /escapes workspace bound/
    )
  })
})
