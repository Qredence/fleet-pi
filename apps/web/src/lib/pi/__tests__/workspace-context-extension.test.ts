import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import workspaceContextExtension from "../../../../../../.pi/extensions/workspace-context"

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

const { readProjectMemoryIndexSpy } = vi.hoisted(() => ({
  readProjectMemoryIndexSpy: vi.fn(),
}))

vi.mock(
  "../../../../../../.pi/extensions/lib/workspace-memory-index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../../../.pi/extensions/lib/workspace-memory-index")
      >()
    return {
      ...actual,
      readProjectMemoryIndex: (cwd: string) => {
        readProjectMemoryIndexSpy(cwd)
        return actual.readProjectMemoryIndex(cwd)
      },
    }
  }
)

const roots: Array<string> = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
  readProjectMemoryIndexSpy.mockClear()
})

describe("workspace-context extension per-turn memory caching", () => {
  it("caches readProjectMemoryIndex within a multi-tool turn and invalidates on mutating tool results or agent_end", async () => {
    const root = mkdtempSync(join(tmpdir(), "fleet-pi-ws-ext-"))
    roots.push(root)
    mkdirSync(join(root, "agent-workspace", "memory", "project"), {
      recursive: true,
    })
    writeFileSync(
      join(root, "agent-workspace", "memory", "project", "decisions.md"),
      "# Decisions\n\n- Use Neon Postgres.\n"
    )

    const handlers = new Map<string, (...args: Array<unknown>) => unknown>()
    const pi = {
      on: (name: string, handler: (...args: Array<unknown>) => unknown) => {
        handlers.set(name, handler)
      },
    } as unknown as ExtensionAPI

    workspaceContextExtension(pi)

    const ctx = {
      sessionManager: {
        getCwd: () => root,
      },
    }

    const beforeStart = handlers.get("before_agent_start")!
    const onContext = handlers.get("context")!
    const onToolResult = handlers.get("tool_result")!
    const onAgentEnd = handlers.get("agent_end")!

    const startResult = (await beforeStart({}, ctx)) as {
      message: { customType: string; content: string }
    }
    expect(readProjectMemoryIndexSpy).toHaveBeenCalledTimes(1)

    const messages = [
      startResult.message,
      { role: "user", content: "how is Postgres configured?" },
    ]

    // Multiple LLM calls inside the same turn reuse the cached memory index.
    await onContext({ messages }, ctx)
    await onContext({ messages }, ctx)
    expect(readProjectMemoryIndexSpy).toHaveBeenCalledTimes(1)

    // Read-only tools keep the turn cache warm.
    onToolResult({ toolName: "read" }, ctx)
    await onContext({ messages }, ctx)
    expect(readProjectMemoryIndexSpy).toHaveBeenCalledTimes(1)

    // Mutating tools invalidate the turn cache so fresh memory is read.
    onToolResult({ toolName: "workspace_write" }, ctx)
    await onContext({ messages }, ctx)
    expect(readProjectMemoryIndexSpy).toHaveBeenCalledTimes(2)

    // Ending the turn clears the cache for subsequent turns.
    onAgentEnd({}, ctx)
    await onContext({ messages }, ctx)
    expect(readProjectMemoryIndexSpy).toHaveBeenCalledTimes(3)
  })
})
