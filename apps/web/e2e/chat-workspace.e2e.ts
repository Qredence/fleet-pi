import { readFile } from "node:fs/promises"

import { expect, test } from "@playwright/test"

import {
  FACTORY_FILE_PATH,
  MOCK_WORKSPACE_FILES,
  MOCK_WORKSPACE_TREE,
  MOCK_WORKSPACE_TREE_WITHOUT_FACTORY,
  expandWorkspacePath,
  mockChatModels,
  mockChatResources,
  mockChatSessions,
  mockChatStream,
  mockWorkspaceFile,
  mockWorkspaceTree,
} from "./chat-flows-support"

test.describe("chat workspace", () => {
  test("shows the agent workspace filesystem tab", async ({ page }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockWorkspaceTree(page)
    await mockWorkspaceFile(page)

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    await page.getByRole("tab", { name: "Pi Resources" }).click()

    const resourcesCanvas = page.locator('[data-testid="pi-resources-canvas"]')
    await expect(resourcesCanvas).toBeVisible()
    await page.getByRole("tab", { name: "Workspace", exact: true }).click()

    const workspaceCanvas = page.locator('[data-testid="pi-workspace-canvas"]')
    await expect(workspaceCanvas).toBeVisible()
    const workspaceTree = workspaceCanvas.locator(
      '[data-testid="workspace-tree"]'
    )
    await expect(workspaceTree).toBeVisible()
    await expect(workspaceTree.getByText("agent-workspace")).toBeVisible()
    await expect(
      workspaceTree.getByRole("button", { name: "memory", exact: true })
    ).toBeVisible()
    await expect(
      workspaceTree.getByRole("button", { name: "pi", exact: true })
    ).toBeVisible()
    await expect(
      workspaceTree.getByRole("button", { name: "system", exact: true })
    ).toBeVisible()
    await expect(
      workspaceTree.getByRole("button", { name: "scratch", exact: true })
    ).toBeVisible()
    await expect(
      workspaceTree.getByRole("button", { name: "identity.md", exact: true })
    ).toHaveCount(0)
    await expect(
      workspaceTree.getByRole("button", { name: "factory.md", exact: true })
    ).toHaveCount(0)

    await expandWorkspacePath(workspaceTree, ["memory", "research"])
    await expect(
      workspaceTree.getByRole("button", { name: "factory.md", exact: true })
    ).toBeVisible()
    await expect(
      workspaceTree.getByRole("button", { name: "hermes.md", exact: true })
    ).toBeVisible()

    await expandWorkspacePath(workspaceTree, ["system"])
    await expect(
      workspaceTree.getByRole("button", {
        name: "workspace-policy.md",
        exact: true,
      })
    ).toBeVisible()
    await expect(
      workspaceTree.getByRole("button", {
        name: "constraints.md",
        exact: true,
      })
    ).toBeVisible()

    await expandWorkspacePath(workspaceTree, ["scratch", "tmp"])
    await expect(
      workspaceTree.getByRole("button", { name: ".gitkeep", exact: true })
    ).toBeVisible()

    await workspaceTree.getByRole("button", { name: "factory.md" }).click()
    const workspacePreview = workspaceCanvas.locator(
      '[data-testid="workspace-preview"]'
    )
    await expect(workspacePreview).toBeVisible()
    await expect(
      workspacePreview.getByText("factory.md", { exact: true })
    ).toBeVisible()
    await expect(
      workspacePreview.getByRole("heading", { name: "Factory" })
    ).toBeVisible()
    await expect(
      workspacePreview.getByText("Purpose: Research notes for Factory.")
    ).toBeVisible()
    await expect(
      workspaceTree.getByRole("button", { name: "factory.md" })
    ).toHaveAttribute("aria-pressed", "true")
    await expect(
      workspaceTree.getByText("Diagnostics", { exact: true })
    ).toHaveCount(0)

    await page.getByRole("tab", { name: "Pi Resources" }).click()
    await expect(
      resourcesCanvas.getByText("codebase-research", { exact: true })
    ).toBeVisible()
  })

  test("shows the artifacts tab scoped to agent-workspace/artifacts", async ({
    page,
  }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockWorkspaceTree(page)
    await mockWorkspaceFile(page)

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    await page
      .getByRole("tab", { name: "Workspace artifacts", exact: true })
      .click()

    const artifactsCanvas = page.locator('[data-testid="pi-artifacts-canvas"]')
    await expect(artifactsCanvas).toBeVisible()

    const artifactsTree = artifactsCanvas.locator(
      '[data-testid="artifacts-tree"]'
    )
    await expect(artifactsTree).toBeVisible()
    await expect(artifactsTree.getByText("artifacts")).toBeVisible()
    await expect(
      artifactsTree.getByRole("button", { name: "memory", exact: true })
    ).toHaveCount(0)
    await expect(
      artifactsTree.getByText("Diagnostics", { exact: true })
    ).toHaveCount(0)
    await expect(
      artifactsTree.getByRole("button", { name: "reports", exact: true })
    ).toBeVisible()

    await expandWorkspacePath(artifactsTree, ["reports"])
    await artifactsTree
      .getByRole("button", { name: "summary.md", exact: true })
      .click()

    const preview = artifactsCanvas.locator('[data-testid="workspace-preview"]')
    await expect(preview).toBeVisible()
    await expect(preview.getByText("summary.md", { exact: true })).toBeVisible()
  })

  test("clears workspace preview when switching to the artifacts tab", async ({
    page,
  }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockWorkspaceTree(page)
    await mockWorkspaceFile(page)

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    await page.getByRole("tab", { name: "Workspace", exact: true }).click()

    const workspaceCanvas = page.locator('[data-testid="pi-workspace-canvas"]')
    await expect(workspaceCanvas).toBeVisible()

    const workspaceTree = workspaceCanvas.locator(
      '[data-testid="workspace-tree"]'
    )
    await expandWorkspacePath(workspaceTree, ["memory", "project"])
    await workspaceTree
      .getByRole("button", { name: "architecture.md", exact: true })
      .click()

    const workspacePreview = workspaceCanvas.locator(
      '[data-testid="workspace-preview"]'
    )
    await expect(
      workspacePreview.getByText("architecture.md", { exact: true })
    ).toBeVisible()

    await page
      .getByRole("tab", { name: "Workspace artifacts", exact: true })
      .click()

    const artifactsCanvas = page.locator('[data-testid="pi-artifacts-canvas"]')
    await expect(artifactsCanvas).toBeVisible()

    const artifactsPreview = artifactsCanvas.locator(
      '[data-testid="workspace-preview"]'
    )
    await expect(
      artifactsPreview.getByText("Select an artifact", { exact: true })
    ).toBeVisible()
    await expect(
      artifactsPreview.getByText("architecture.md", { exact: true })
    ).toHaveCount(0)
  })

  test("clears artifact preview when switching to the workspace tab", async ({
    page,
  }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockWorkspaceTree(page)
    await mockWorkspaceFile(page)

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    await page
      .getByRole("tab", { name: "Workspace artifacts", exact: true })
      .click()

    const artifactsCanvas = page.locator('[data-testid="pi-artifacts-canvas"]')
    await expect(artifactsCanvas).toBeVisible()

    const artifactsTree = artifactsCanvas.locator(
      '[data-testid="artifacts-tree"]'
    )
    await expandWorkspacePath(artifactsTree, ["reports"])
    await artifactsTree
      .getByRole("button", { name: "summary.md", exact: true })
      .click()

    const artifactsPreview = artifactsCanvas.locator(
      '[data-testid="workspace-preview"]'
    )
    await expect(
      artifactsPreview.getByText("summary.md", { exact: true })
    ).toBeVisible()

    await page.getByRole("tab", { name: "Workspace", exact: true }).click()

    const workspaceCanvas = page.locator('[data-testid="pi-workspace-canvas"]')
    await expect(workspaceCanvas).toBeVisible()

    const workspacePreview = workspaceCanvas.locator(
      '[data-testid="workspace-preview"]'
    )
    await expect(
      workspacePreview.getByText("Select a file", { exact: true })
    ).toBeVisible()
    await expect(
      workspacePreview.getByText("summary.md", { exact: true })
    ).toHaveCount(0)
  })

  for (const [tool, field] of [
    ["Write", "file_path"],
    ["Write", "path"],
    ["Edit", "path"],
    ["Read", "file_path"],
    ["Read", "path"],
  ] as const) {
    test(`opens artifacts from a completed ${tool} tool ${field} click`, async ({
      page,
    }) => {
      await mockChatModels(page)
      await mockChatSessions(page)
      await mockChatResources(page)
      await mockWorkspaceTree(page)
      await mockWorkspaceFile(page)
      await mockChatStream(page, {
        assistantText: "Saved the artifact report.",
        toolParts: [
          {
            type: `tool-${tool}`,
            toolCallId: "write-artifact-summary",
            state: "output-available",
            input: {
              [field]: "agent-workspace/artifacts/reports/summary.md",
              ...(tool === "Write" && {
                content: "# Summary\n\nArtifact report preview.\n",
              }),
              ...(tool === "Edit" && {
                old_string: "# Summary\n\nOld preview.\n",
                new_string: "# Summary\n\nArtifact report preview.\n",
              }),
            },
            output: {
              content: "# Summary\n\nArtifact report preview.\n",
            },
          },
        ],
      })

      await page.goto("/")
      await page.waitForLoadState("networkidle")

      const textarea = page.locator('textarea[placeholder="Send a message..."]')
      await textarea.fill(`${tool} an artifact report`)
      await page.keyboard.press("Enter")

      const pathButton = page.getByRole("button", {
        name: "summary.md",
        exact: true,
      })
      await expect(pathButton).toBeVisible({ timeout: 10000 })
      await pathButton.click()

      const artifactsCanvas = page.locator(
        '[data-testid="pi-artifacts-canvas"]'
      )
      await expect(artifactsCanvas).toBeVisible()
      const preview = artifactsCanvas.locator(
        '[data-testid="workspace-preview"]'
      )
      await expect(
        preview.getByText("summary.md", { exact: true })
      ).toBeVisible()
      await expect(
        preview.getByRole("heading", { name: "Summary" })
      ).toBeVisible()
    })
  }
  test("keeps workspace browsing and chat usable after resource browsing", async ({
    page,
  }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockWorkspaceTree(page)
    await mockWorkspaceFile(page)
    await mockChatStream(page, {
      assistantText: "Diagnostics do not block chat.",
    })

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    await page.getByRole("tab", { name: "Pi Resources" }).click()
    const resourcesCanvas = page.locator('[data-testid="pi-resources-canvas"]')
    await expect(resourcesCanvas).toBeVisible()
    await expect(
      resourcesCanvas.getByTestId("resource-chip-section-diagnostics")
    ).toHaveCount(0)

    await page.getByRole("tab", { name: "Workspace", exact: true }).click()
    const workspaceCanvas = page.locator('[data-testid="pi-workspace-canvas"]')
    await expect(workspaceCanvas).toBeVisible()
    const workspaceTree = workspaceCanvas.locator(
      '[data-testid="workspace-tree"]'
    )
    await expandWorkspacePath(workspaceTree, ["memory", "research"])
    await workspaceTree.getByRole("button", { name: "factory.md" }).click()

    const preview = workspaceCanvas.locator('[data-testid="workspace-preview"]')
    await expect(
      preview.getByRole("heading", { name: "Factory" })
    ).toBeVisible()
    await expect(
      workspaceCanvas.getByText("Diagnostics", { exact: true })
    ).toHaveCount(0)

    const textarea = page.locator('textarea[placeholder="Send a message..."]')
    await expect(textarea).toBeVisible()
    await textarea.fill("Can you still help?")
    await page.keyboard.press("Enter")

    await expect(page.locator("text=Can you still help?").first()).toBeVisible()
    await expect(
      page.locator("text=Diagnostics do not block chat.")
    ).toBeVisible({ timeout: 10000 })
  })

  test("clears stale workspace previews for degraded responses and refresh removals", async ({
    page,
  }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockWorkspaceTree(page, [
      MOCK_WORKSPACE_TREE,
      MOCK_WORKSPACE_TREE_WITHOUT_FACTORY,
    ])
    await mockWorkspaceFile(page)

    await page.goto("/")
    await page.waitForLoadState("networkidle")
    await page.getByRole("tab", { name: "Workspace", exact: true }).click()

    const workspaceCanvas = page.locator('[data-testid="pi-workspace-canvas"]')
    await expect(workspaceCanvas).toBeVisible()
    const workspaceTree = workspaceCanvas.locator(
      '[data-testid="workspace-tree"]'
    )
    const preview = workspaceCanvas.locator('[data-testid="workspace-preview"]')

    await expandWorkspacePath(workspaceTree, ["memory", "research"])
    await workspaceTree.getByRole("button", { name: "factory.md" }).click()
    await expect(
      preview.getByRole("heading", { name: "Factory" })
    ).toBeVisible()

    await expandWorkspacePath(workspaceTree, ["artifacts", "reports"])
    await workspaceTree.getByRole("button", { name: "large-report.md" }).click()
    await expect(preview.getByText("Preview too large")).toBeVisible()
    await expect(preview.getByRole("heading", { name: "Factory" })).toHaveCount(
      0
    )

    await workspaceTree
      .getByRole("button", { name: "binary-report.bin" })
      .click()
    await expect(preview.getByText("Unsupported preview")).toBeVisible()
    await expect(preview.getByRole("heading", { name: "Factory" })).toHaveCount(
      0
    )

    await workspaceTree.getByRole("button", { name: "broken.md" }).click()
    await expect(preview.getByText("Unable to load preview")).toBeVisible()
    await expect(
      preview.getByText("Workspace preview is temporarily unavailable.")
    ).toBeVisible()
    await expect(preview.getByRole("heading", { name: "Factory" })).toHaveCount(
      0
    )

    await workspaceTree.getByRole("button", { name: "factory.md" }).click()
    await expect(
      preview.getByRole("heading", { name: "Factory" })
    ).toBeVisible()
    await workspaceCanvas
      .getByRole("button", { name: "Refresh Workspace" })
      .click()

    await expect(
      workspaceTree.getByRole("button", { name: "factory.md", exact: true })
    ).toHaveCount(0)
    await expect(preview.getByText("Select a file")).toBeVisible()
    await expect(preview.getByRole("heading", { name: "Factory" })).toHaveCount(
      0
    )
  })
})

test.describe("markdown code fences", () => {
  test("preserves fenced code payloads, copy, and download in preview and chat", async ({
    context,
    page,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])

    const pythonCode = 'def greet():\n    return "hi"'
    const unknownCode = "plain text"
    const embeddedTsCode = 'const fence = "```" + lang\nconsole.log(fence)'
    const nestedMdCode = "```ts\nconst x = 1\n```"
    const numberedCode = "1.\n\nSecond line"

    const markdownFixture = [
      "1.\n\nFirst item",
      `\`\`\`python\n${pythonCode}\n\`\`\``,
      `\`\`\`unknownlang\n${unknownCode}\n\`\`\``,
      `\`\`\`ts\n${embeddedTsCode}\n\`\`\``,
      `\`\`\`\`markdown\n${nestedMdCode}\n\`\`\`\``,
      `\`\`\`text\n${numberedCode}\n\`\`\``,
    ].join("\n\n")

    const expectedBlocks = [
      { lang: "python", ext: "py", code: pythonCode },
      { lang: "text", ext: "txt", code: unknownCode },
      { lang: "ts", ext: "ts", code: embeddedTsCode },
      { lang: "markdown", ext: "md", code: nestedMdCode },
      { lang: "text", ext: "txt", code: numberedCode },
    ]

    const files = new Map(MOCK_WORKSPACE_FILES)
    files.set(FACTORY_FILE_PATH, {
      status: 200,
      body: {
        path: FACTORY_FILE_PATH,
        name: "factory.md",
        content: markdownFixture,
        mediaType: "text/markdown",
        status: "ok",
      },
    })

    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockWorkspaceTree(page)
    await mockWorkspaceFile(page, files)
    await mockChatStream(page, { assistantText: markdownFixture })

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    // Verify rendered fixtures in both light and dark themes in Markdown preview.
    await page.getByRole("tab", { name: "Workspace", exact: true }).click()
    const workspaceCanvas = page.locator('[data-testid="pi-workspace-canvas"]')
    const workspaceTree = workspaceCanvas.locator(
      '[data-testid="workspace-tree"]'
    )
    await expandWorkspacePath(workspaceTree, ["memory", "research"])
    await workspaceTree.getByRole("button", { name: "factory.md" }).click()

    const preview = workspaceCanvas.locator('[data-testid="workspace-preview"]')
    const previewBlocks = preview.locator('[data-streamdown="code-block"]')
    await expect(previewBlocks).toHaveCount(expectedBlocks.length)
    await expect(
      preview.locator("ol li").filter({ hasText: "First item" })
    ).toBeVisible()

    for (const isDark of [false, true]) {
      await page.evaluate((dark) => {
        document.documentElement.classList.toggle("dark", dark)
      }, isDark)
      for (const [index, expected] of expectedBlocks.entries()) {
        const block = previewBlocks.nth(index)
        await expect(block).toHaveAttribute("data-language", expected.lang)
        const text = await block
          .locator('[data-streamdown="code-block-body"] code')
          .innerText()
        expect(text).toContain(expected.code.split("\n")[0])
        if (expected.lang === "ts") {
          expect(text).toContain('const fence = "```" + lang')
          expect(text).not.toContain("```text")
        }
        if (expected.lang === "markdown") {
          expect(text).toContain("```ts")
          expect(text).toContain("const x = 1")
        }
        if (expected.code === numberedCode) {
          expect(text).not.toContain("1. Second line")
          expect(text).toMatch(/1\.\s*\n\s*\nSecond line/)
        }
      }
    }

    // Exercise actual Copy and Download buttons on every code block in preview.
    for (const [index, expected] of expectedBlocks.entries()) {
      const block = previewBlocks.nth(index)
      await block.locator('[data-streamdown="code-block-copy-button"]').click()
      const copied = await page.evaluate(() => navigator.clipboard.readText())
      expect(copied.replace(/\n$/, "")).toBe(expected.code)

      const downloadPromise = page.waitForEvent("download")
      await block
        .locator('[data-streamdown="code-block-download-button"]')
        .click()
      const download = await downloadPromise
      expect(download.suggestedFilename().endsWith(`.${expected.ext}`)).toBe(
        true
      )
      const downloadPath = await download.path()
      if (!downloadPath) {
        throw new Error(`Expected download path for ${expected.lang}`)
      }
      const downloaded = await readFile(downloadPath, "utf8")
      expect(downloaded.replace(/\n$/, "")).toBe(expected.code)
    }

    // Verify mocked streamed chat reply preserves the exact same payloads and Copy/Download.
    const textarea = page.locator('textarea[placeholder="Send a message..."]')
    await textarea.fill("Show code fixtures")
    await page.keyboard.press("Enter")

    const messageList = page.locator(".an-message-list")
    const chatBlocks = messageList.locator('[data-streamdown="code-block"]')
    await expect(chatBlocks).toHaveCount(expectedBlocks.length, {
      timeout: 10000,
    })
    await expect(
      messageList.locator("ol li").filter({ hasText: "First item" })
    ).toBeVisible()
    for (const [index, expected] of expectedBlocks.entries()) {
      const block = chatBlocks.nth(index)
      await expect(block).toHaveAttribute("data-language", expected.lang)
      await block.locator('[data-streamdown="code-block-copy-button"]').click()
      const copied = await page.evaluate(() => navigator.clipboard.readText())
      expect(copied.replace(/\n$/, "")).toBe(expected.code)

      const downloadPromise = page.waitForEvent("download")
      await block
        .locator('[data-streamdown="code-block-download-button"]')
        .click()
      const download = await downloadPromise
      expect(download.suggestedFilename().endsWith(`.${expected.ext}`)).toBe(
        true
      )
      const downloadPath = await download.path()
      if (!downloadPath) {
        throw new Error(`Expected chat download path for ${expected.lang}`)
      }
      const downloaded = await readFile(downloadPath, "utf8")
      expect(downloaded.replace(/\n$/, "")).toBe(expected.code)
    }
  })
})
