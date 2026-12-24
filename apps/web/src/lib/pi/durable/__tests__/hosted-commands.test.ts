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

  it("reads multiple prompt files concurrently in parallel", async () => {
    let inFlight = 0
    let maxInFlight = 0
    const reader: HostedWorkspaceReader = {
      list: async () => [
        { name: "alpha.md", isDirectory: false },
        { name: "beta.md", isDirectory: false },
        { name: "gamma.md", isDirectory: false },
      ],
      read: async (path) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 10))
        inFlight -= 1
        return `---\ndescription: ${path}\n---\nBody`
      },
    }

    const result = await listHostedSlashCommands(reader)
    expect(maxInFlight).toBe(3)
    expect(
      result.commands
        .filter((command) => command.source === "prompt")
        .map((command) => command.name)
    ).toEqual(["alpha", "beta", "gamma"])
  })
})
