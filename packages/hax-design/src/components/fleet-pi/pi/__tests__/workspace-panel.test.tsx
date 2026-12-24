import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ArtifactsPanelContent } from "../artifacts-panel"
import {
  WorkspacePanelContent,
  buildSafeCodeFence,
  buildSafeSvgDataUrl,
  detectWorkspacePreviewKind,
  filterWorkspaceNodes,
  formatWorkspaceFileSize,
  getWorkspaceCodeLanguage,
  isAncestorDirectory,
} from "../workspace-panel"

import type { WorkspaceTreeResponse } from "@workspace/pi-protocol/chat-protocol"

const SAMPLE_WORKSPACE: WorkspaceTreeResponse = {
  root: "agent-workspace",
  diagnostics: [],
  nodes: [
    {
      name: "artifacts",
      path: "agent-workspace/artifacts",
      type: "directory",
      children: [
        {
          name: "diagrams",
          path: "agent-workspace/artifacts/diagrams",
          type: "directory",
          children: [
            {
              name: "arch.svg",
              path: "agent-workspace/artifacts/diagrams/arch.svg",
              type: "file",
            },
          ],
        },
        {
          name: "dashboard.openui",
          path: "agent-workspace/artifacts/dashboard.openui",
          type: "file",
        },
      ],
    },
    {
      name: "memory",
      path: "agent-workspace/memory",
      type: "directory",
      children: [
        {
          name: "notes.md",
          path: "agent-workspace/memory/notes.md",
          type: "file",
        },
      ],
    },
  ],
}

describe("workspace-panel helpers", () => {
  it("detects preview kinds for openui, svg, markdown, and code/text files", () => {
    expect(detectWorkspacePreviewKind("agent-workspace/ui.openui")).toBe(
      "openui"
    )
    expect(detectWorkspacePreviewKind("agent-workspace/icon.svg")).toBe("svg")
    expect(detectWorkspacePreviewKind("agent-workspace/README.md")).toBe(
      "markdown"
    )
    for (const ext of [
      "json",
      "ts",
      "tsx",
      "js",
      "yaml",
      "yml",
      "csv",
      "jsonl",
      "toml",
      "css",
      "sh",
      "log",
    ]) {
      expect(detectWorkspacePreviewKind(`agent-workspace/file.${ext}`)).toBe(
        "code"
      )
    }
    expect(
      detectWorkspacePreviewKind("agent-workspace/Makefile", "text/plain")
    ).toBe("code")
  })

  it("maps code languages and builds safe code fences around embedded backticks", () => {
    expect(getWorkspaceCodeLanguage("a/b/config.jsonl")).toBe("json")
    expect(getWorkspaceCodeLanguage("a/b/schema.tsx")).toBe("tsx")
    expect(getWorkspaceCodeLanguage("a/b/data.csv")).toBe("text")

    const fenced = buildSafeCodeFence("hello\n```ts\nx\n```", "md")
    expect(fenced.startsWith("````md\n")).toBe(true)
    expect(fenced.endsWith("\n````")).toBe(true)
  })

  it("formats file sizes and encodes safe SVG data URLs", () => {
    expect(formatWorkspaceFileSize(undefined)).toBeNull()
    expect(formatWorkspaceFileSize(512)).toBe("512 B")
    expect(formatWorkspaceFileSize(2048)).toBe("2.0 KB")
    expect(formatWorkspaceFileSize(1024 * 1024 * 2.5)).toBe("2.5 MB")

    const validUrl = buildSafeSvgDataUrl('<svg viewBox="0 0 10 10"></svg>')
    expect(validUrl).toContain("data:image/svg+xml;charset=utf-8,")
    expect(buildSafeSvgDataUrl("<script>alert(1)</script>")).toBeNull()

    const sanitizedUrl = buildSafeSvgDataUrl(
      '<svg onload="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)"><rect /></a></svg>'
    )
    expect(sanitizedUrl).not.toBeNull()
    const decoded = decodeURIComponent(sanitizedUrl ?? "")
    expect(decoded).not.toContain("<script")
    expect(decoded).not.toContain("onload=")
    expect(decoded).not.toContain("javascript:")
  })

  it("identifies ancestor directories and filters tree nodes by name or path", () => {
    expect(
      isAncestorDirectory(
        "agent-workspace/artifacts",
        "agent-workspace/artifacts/diagrams/arch.svg"
      )
    ).toBe(true)
    expect(
      isAncestorDirectory(
        "agent-workspace/memory",
        "agent-workspace/artifacts/diagrams/arch.svg"
      )
    ).toBe(false)

    const filtered = filterWorkspaceNodes(SAMPLE_WORKSPACE.nodes, "arch.svg")
    expect(filtered).toHaveLength(1)
    expect(filtered[0]?.name).toBe("artifacts")
    expect(filtered[0]?.children?.[0]?.name).toBe("diagrams")
    expect(filtered[0]?.children?.[0]?.children?.[0]?.name).toBe("arch.svg")
  })
})

describe("WorkspacePanelContent and ArtifactsPanelContent", () => {
  it("renders tree filter input and auto-expands ancestor directories for nested selectedPath", () => {
    const html = renderToStaticMarkup(
      <WorkspacePanelContent
        loadWorkspaceFile={() =>
          Promise.resolve({
            content: "<svg></svg>",
            mediaType: "text/plain",
            name: "arch.svg",
            path: "agent-workspace/artifacts/diagrams/arch.svg",
            size: 128,
          })
        }
        loading={false}
        onAskAboutFile={() => {}}
        onSelectedPathChange={() => {}}
        selectedPath="agent-workspace/artifacts/diagrams/arch.svg"
        workspace={SAMPLE_WORKSPACE}
      />
    )

    expect(html).toContain('aria-label="Filter workspace files"')
    expect(html).toContain("arch.svg")
    expect(html).toContain('aria-pressed="true"')
  })

  it("scopes ArtifactsPanelContent to agent-workspace/artifacts", () => {
    const html = renderToStaticMarkup(
      <ArtifactsPanelContent
        loadWorkspaceFile={() =>
          Promise.resolve({
            content: "root = Stack()",
            mediaType: "text/plain",
            name: "dashboard.openui",
            path: "agent-workspace/artifacts/dashboard.openui",
          })
        }
        loading={false}
        onAskAboutFile={() => {}}
        workspace={SAMPLE_WORKSPACE}
      />
    )

    expect(html).toContain('data-testid="artifacts-tree"')
    expect(html).toContain("dashboard.openui")
    expect(html).not.toContain("notes.md")
  })
})
