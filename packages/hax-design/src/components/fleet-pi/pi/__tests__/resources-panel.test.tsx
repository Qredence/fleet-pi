import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ResourcesPanelContent } from "../resources-panel"
import {
  displayResourcePath,
  filterResourceGroups,
  getResourceGroups,
  resolveResourceWorkspacePath,
} from "../shared"

import type { ChatResourcesResponse } from "@workspace/pi-protocol/chat-protocol"

const SAMPLE_RESOURCES: ChatResourcesResponse = {
  diagnostics: [],
  skills: [
    {
      name: "tdd",
      description: "Test-driven development workflow",
      installedInWorkspace: true,
      source: "workspace",
      activationStatus: "active",
      workspacePath: "agent-workspace/pi/skills/tdd/SKILL.md",
      path: "/Users/alice/custom-checkout/agent-workspace/pi/skills/tdd/SKILL.md",
    },
  ],
  prompts: [
    {
      name: "review",
      description: "Review pending diff carefully",
      source: "workspace",
      activationStatus: "reload-required",
      workspacePath: "agent-workspace/pi/prompts/review.md",
    },
  ],
  extensions: [
    {
      name: "sandbox",
      description: "Daytona sandbox adapter",
      source: "project",
      activationStatus: "staged",
      path: "/Users/alice/my-repo/.pi/extensions/sandbox.ts",
    },
  ],
  packages: [],
  themes: [],
  agentsFiles: [],
}

describe("Pi resources helpers", () => {
  it("strips workspace/project anchors without hardcoding /fleet-pi/", () => {
    expect(
      displayResourcePath(
        "/Volumes/SSD-T7/any-folder/agent-workspace/pi/skills/tdd/SKILL.md"
      )
    ).toBe("agent-workspace/pi/skills/tdd/SKILL.md")
    expect(
      displayResourcePath("/Users/alice/worktree-xyz/.pi/extensions/a.ts")
    ).toBe(".pi/extensions/a.ts")
    expect(displayResourcePath("/Users/alice/notes/plan.md")).toBe(
      "~/notes/plan.md"
    )
  })

  it("resolves workspace paths only for workspace-backed resources", () => {
    expect(resolveResourceWorkspacePath(SAMPLE_RESOURCES.skills[0])).toBe(
      "agent-workspace/pi/skills/tdd/SKILL.md"
    )
    expect(
      resolveResourceWorkspacePath(SAMPLE_RESOURCES.extensions[0])
    ).toBeNull()
  })

  it("filters resource groups across name, description, and source", () => {
    const groups = getResourceGroups(SAMPLE_RESOURCES, null)
    const byDescription = filterResourceGroups(groups, "workflow")
    expect(byDescription.map((group) => group.id)).toEqual(["skills"])
    expect(byDescription[0]?.items.map((item) => item.name)).toEqual(["tdd"])
  })
})

describe("ResourcesPanelContent", () => {
  it("renders search input, inline descriptions, semantic badges, clickable workspace files, and command insert buttons", () => {
    const html = renderToStaticMarkup(
      <ResourcesPanelContent
        loading={false}
        onInsertCommand={() => {}}
        onOpenResourcePath={() => {}}
        resources={SAMPLE_RESOURCES}
        workspace={null}
      />
    )

    expect(html).toContain('aria-label="Filter Pi resources"')
    expect(html).toContain("Test-driven development workflow")
    expect(html).toContain("Review pending diff carefully")
    expect(html).toContain("Daytona sandbox adapter")

    // Semantic status tokens (no ad-hoc shadow divs)
    expect(html).toContain("border-success/30")
    expect(html).toContain("border-warning/30")
    expect(html).toContain("border-info/30")
    expect(html).not.toContain("shadow-[0_1px_4px_-1px_rgba(0,0,0,0.06)]")

    // Workspace-backed skill has open action; project-only extension does not
    expect(html).toContain(
      'title="Open agent-workspace/pi/skills/tdd/SKILL.md"'
    )
    expect(html).not.toContain('title="Open .pi/extensions/sandbox.ts"')

    // Insert /command buttons appear for skills & prompts, not extensions
    expect(html).toContain('aria-label="Insert /tdd"')
    expect(html).toContain('aria-label="Insert /review"')
    expect(html).not.toContain('aria-label="Insert /sandbox"')
  })
})
