// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { computeHasFrontendSkill, useChatSuggestions } from "../use-chat-view"

import type { WorkspaceTreeResponse } from "@workspace/pi-protocol/chat-protocol"
import type { ChatMessage } from "@workspace/pi-protocol/chat-types"

const TREE_WITH_FRONTEND: WorkspaceTreeResponse = {
  root: "agent-workspace",
  diagnostics: [],
  nodes: [
    {
      name: "pi",
      path: "pi",
      type: "directory",
      children: [
        {
          name: "skills",
          path: "pi/skills",
          type: "directory",
          children: [
            {
              name: "frontend-design",
              path: "pi/skills/frontend-design",
              type: "directory",
            },
          ],
        },
      ],
    },
  ],
}

describe("computeHasFrontendSkill", () => {
  it("detects frontend skills by walking nested workspace nodes without JSON.stringify", () => {
    const stringifySpy = vi.spyOn(JSON, "stringify")
    try {
      expect(computeHasFrontendSkill(null, TREE_WITH_FRONTEND)).toBe(true)
      expect(
        computeHasFrontendSkill(null, {
          root: "agent-workspace",
          diagnostics: [],
          nodes: [{ name: "notes.md", path: "notes.md", type: "file" }],
        })
      ).toBe(false)
      expect(stringifySpy).not.toHaveBeenCalled()
    } finally {
      stringifySpy.mockRestore()
    }
  })
})

describe("useChatSuggestions", () => {
  it("returns a stable empty array without scanning messages when disabled", () => {
    const firstMessages: Array<ChatMessage> = [
      { id: "1", role: "assistant", parts: [{ type: "text", text: "hi" }] },
    ]
    const nextMessages: Array<ChatMessage> = [
      { id: "1", role: "assistant", parts: [{ type: "text", text: "hello" }] },
    ]

    const { result, rerender } = renderHook(
      ({ messages, enabled }) =>
        useChatSuggestions({
          enabled,
          messages,
          mode: "agent",
          resources: null,
          workspaceTree: TREE_WITH_FRONTEND,
        }),
      { initialProps: { messages: firstMessages, enabled: false } }
    )

    const initialRef = result.current
    expect(initialRef).toEqual([])

    rerender({ messages: nextMessages, enabled: false })
    expect(result.current).toBe(initialRef)
  })

  it("produces crisp mode-aware empty-state starter suggestions", () => {
    const { result: agent } = renderHook(() =>
      useChatSuggestions({
        enabled: true,
        messages: [],
        mode: "agent",
        resources: null,
        workspaceTree: null,
      })
    )
    expect(agent.current.map((item) => item.id)).toEqual([
      "overview",
      "frontend",
      "docs",
    ])
    expect(agent.current[1]?.label).toBe("Explore available skills")

    const { result: plan } = renderHook(() =>
      useChatSuggestions({
        enabled: true,
        messages: [],
        mode: "plan",
        resources: null,
        workspaceTree: null,
      })
    )
    expect(plan.current.map((item) => item.id)).toEqual([
      "plan-codebase",
      "plan-skill",
      "plan-tests",
    ])
    expect(plan.current[1]?.label).toBe("Plan a new feature step by step")

    const { result: harness } = renderHook(() =>
      useChatSuggestions({
        enabled: true,
        messages: [],
        mode: "harness",
        resources: null,
        workspaceTree: null,
      })
    )
    expect(harness.current.map((item) => item.id)).toEqual([
      "harness-architecture",
      "harness-memory",
      "harness-pi",
    ])
  })
})
