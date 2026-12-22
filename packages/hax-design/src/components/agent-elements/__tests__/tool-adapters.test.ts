import { describe, expect, it } from "vitest"

import { toolRegistry } from "../tools/tool-registry"
import { mapToolInvocationToStep } from "../utils/tool-adapters"

describe("mapToolInvocationToStep", () => {
  it.each(["Write", "Edit", "Read"] as const)(
    "extracts filePath and toolDetail from args.path for %s",
    (toolName) => {
      const step = mapToolInvocationToStep(`${toolName.toLowerCase()}-1`, {
        toolName,
        args: { path: "agent-workspace/artifacts/reports/summary.md" },
        state: "result",
      })

      expect(step.filePath).toBe("agent-workspace/artifacts/reports/summary.md")
      expect(step.toolDetail).toBe("summary.md")
    }
  )

  it("prefers file_path over path when both are provided", () => {
    const step = mapToolInvocationToStep("edit-1", {
      toolName: "Edit",
      args: {
        file_path: "agent-workspace/primary.md",
        path: "agent-workspace/fallback.md",
      },
      state: "result",
    })

    expect(step.filePath).toBe("agent-workspace/primary.md")
    expect(step.toolDetail).toBe("primary.md")
  })
})

describe("toolRegistry path fallback", () => {
  it("uses input.path when input.file_path is missing", () => {
    const part = {
      state: "output-available",
      input: { path: "agent-workspace/artifacts/reports/summary.md" },
    }

    expect(toolRegistry["tool-Read"].subtitle?.(part)).toBe("summary.md")
    expect(toolRegistry["tool-Edit"].title(part)).toBe("summary.md")
    expect(toolRegistry["tool-Write"].subtitle?.(part)).toBe("summary.md")
  })
})
