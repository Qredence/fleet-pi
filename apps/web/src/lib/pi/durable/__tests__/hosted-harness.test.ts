import { createRegistry } from "@earendil-works/pi-durable"
import { describe, expect, it } from "vitest"

import { registerHostedTurn } from "../hosted-harness"
import { daytonaSandboxPort } from "../hosted-sandbox"

import { createHostedTrace, createScriptedSandboxPort } from "./hosted-fixtures"

import type { executeCommand } from "@/lib/daytona/client"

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
    ])
    expect(turn.diagnostics).toEqual([])
  })

  it("sends bash through the Daytona sandbox port and enforces workspace path bounds", async () => {
    const commands: Array<string> = []
    const downloadedPaths: Array<string> = []
    const sandbox = {
      process: {
        executeCommand: (command: string) => {
          commands.push(command)
          return Promise.resolve({ result: "from-daytona\n", exitCode: 0 })
        },
      },
      fs: {
        downloadFile: (path: string) => {
          downloadedPaths.push(path)
          return Promise.resolve(Buffer.from("body"))
        },
        uploadFile: () => Promise.resolve(),
      },
    } as unknown as Parameters<typeof executeCommand>[0]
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
