import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import {
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools"
import { describe, expect, it } from "vitest"

import { createHostedExecutionEnv } from "../hosted-sandbox-env"

import { createHostedTrace, createScriptedSandboxPort } from "./hosted-fixtures"

import type { HostedSandboxPort } from "../hosted-sandbox-env"
import type { ToolExecutionApi } from "@earendil-works/pi-durable"

function outputText(result: { output?: unknown }) {
  const output = result.output
  if (!Array.isArray(output)) return ""
  return output
    .flatMap((item) => {
      if (!item || typeof item !== "object" || !("text" in item)) return []
      return typeof item.text === "string" ? [item.text] : []
    })
    .join("\n")
}

describe("hosted execution env", () => {
  it("runs stock read, write, and edit against the text port", async () => {
    const port = createScriptedSandboxPort(createHostedTrace(), {
      "scratch/note.txt": "alpha beta",
    })
    const env = createHostedExecutionEnv("hosted-workspace", port)
    const api = { env } as ToolExecutionApi
    const context = BACKGROUND_CONTEXT

    const read = await createReadTool().execute(
      { path: "scratch/note.txt" },
      api,
      context
    )
    expect(outputText(read)).toBe("alpha beta")

    const write = await createWriteTool().execute(
      { path: "scratch/note.txt", content: "written" },
      api,
      context
    )
    expect(outputText(write)).toContain("Successfully wrote")
    await expect(port.read("scratch/note.txt")).resolves.toBe("written")

    const edit = await createEditTool().execute(
      {
        path: "scratch/note.txt",
        edits: [{ oldText: "written", newText: "edited" }],
      },
      api,
      context
    )
    expect(outputText(edit)).toContain("Successfully replaced")
    await expect(port.read("scratch/note.txt")).resolves.toBe("edited")
  })

  it("reports a missing file as not_found", async () => {
    const files = new Map<string, string>()
    const port: HostedSandboxPort = {
      read(path) {
        const text = files.get(path)
        if (text === undefined) {
          return Promise.reject(
            Object.assign(new Error(`No such file: ${path}`), {
              code: "ENOENT",
            })
          )
        }
        return Promise.resolve(text)
      },
      write(path, content) {
        files.set(path, content)
        return Promise.resolve()
      },
      exec() {
        return Promise.resolve({ exitCode: 0, output: "" })
      },
    }
    const env = createHostedExecutionEnv("hosted-workspace", port)
    const missing = await env.fileInfo(
      "scratch/missing.txt",
      BACKGROUND_CONTEXT
    )
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error.code).toBe("not_found")
    await expect(
      env.exists("scratch/missing.txt", BACKGROUND_CONTEXT)
    ).resolves.toEqual({ ok: true, value: false })
    const escaped = await env.absolutePath("../secrets.txt", BACKGROUND_CONTEXT)
    expect(escaped.ok).toBe(false)
  })
})
