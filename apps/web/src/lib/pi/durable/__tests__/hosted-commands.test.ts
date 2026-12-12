import { describe, expect, it } from "vitest"

import { listHostedSlashCommands } from "../hosted-commands"

import type { HostedWorkspaceReader } from "../hosted-workspace-context"

describe("hosted slash commands", () => {
  it("lists workspace prompts with the web builtins", async () => {
    const reader: HostedWorkspaceReader = {
      read: async (path) =>
        path === "pi/prompts/review.md"
          ? "---\ndescription: Review the diff\n---\nLook at $ARGUMENTS\n"
          : undefined,
      list: async (dir) =>
        dir === "pi/prompts"
          ? [
              { name: "review.md", isDirectory: false },
              { name: "notes.txt", isDirectory: false },
            ]
          : [],
    }
    const result = await listHostedSlashCommands(reader)
    const review = result.commands.find((command) => command.name === "review")
    expect(review).toEqual({
      name: "review",
      description: "Review the diff",
      source: "prompt",
      passThrough: true,
    })
    expect(result.commands.some((command) => command.name === "model")).toBe(
      true
    )
    expect(
      result.commands.some(
        (command) => command.source === "prompt" && command.name === "notes.txt"
      )
    ).toBe(false)
  })
})
