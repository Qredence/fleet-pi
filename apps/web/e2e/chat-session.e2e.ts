import { expect, test } from "@playwright/test"

import {
  MOCK_MODELS,
  MOCK_SESSION_FILE,
  MOCK_SESSION_ID,
  mockChatModels,
  mockChatNew,
  mockChatResources,
  mockChatSession,
  mockChatSessions,
  mockChatSettings,
  mockChatStream,
  mockPendingChatSession,
  mockWorkspaceTree,
} from "./chat-flows-support"

test.describe("chat session", () => {
  test("page loads and chat UI is visible", async ({ page }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)

    await page.goto("/")
    await expect(page.getByTestId("chat-shell")).toBeVisible()

    const textarea = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    })
    await expect(textarea).toBeVisible()

    const newSessionButton = page.locator('[aria-label="New session"]')
    await expect(newSessionButton).toBeVisible()
    await expect(newSessionButton).not.toContainText("New session")

    const accountMenuButton = page.locator('[aria-label="Open account menu"]')
    await expect(accountMenuButton).toBeVisible()

    const sessionMenuButton = page.locator('[aria-label="Open conversations"]')
    await expect(sessionMenuButton).toBeVisible()
    await expect(sessionMenuButton).toContainText("Session")

    const modelPicker = page.locator('[aria-label="Select model"]')
    await expect(modelPicker).toBeVisible()

    const modeSelector = page.locator('[aria-label="Select mode"]')
    await expect(modeSelector).toBeVisible()
  })

  test("creates new session and shows empty state", async ({ page }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockChatNew(page)

    await page.goto("/")
    await expect(page.getByTestId("chat-shell")).toBeVisible()

    const newSessionButton = page.locator('[aria-label="New session"]')
    await expect(newSessionButton).toBeVisible()
    await newSessionButton.click()

    const textarea = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    })
    await expect(textarea).toBeVisible()

    const chatColumn = page.getByTestId("chat-column")
    const chatColumnBox = await chatColumn.boundingBox()
    const textareaBox = await textarea.boundingBox()
    expect(chatColumnBox).not.toBeNull()
    expect(textareaBox).not.toBeNull()
    expect(textareaBox?.y ?? 0).toBeGreaterThan(
      (chatColumnBox?.y ?? 0) + (chatColumnBox?.height ?? 0) * 0.65
    )
  })

  test("first browser visit boots panels and persists one fresh session", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.clear()
    })
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockChatSettings(page)
    await mockWorkspaceTree(page)
    await mockChatStream(page, {
      assistantText: "First visit ready.",
    })

    let sessionHydrationRequests = 0
    let chatPostRequests = 0

    page.on("request", (request) => {
      const { pathname } = new URL(request.url())
      if (pathname === "/api/chat/session") {
        sessionHydrationRequests += 1
      }
      if (pathname === "/api/chat" && request.method() === "POST") {
        chatPostRequests += 1
      }
    })

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    await expect
      .poll(() =>
        page.evaluate(() =>
          window.localStorage.getItem("fleet-pi-chat-session")
        )
      )
      .toBe(null)
    expect(sessionHydrationRequests).toBe(0)

    await page.getByRole("tab", { name: "Pi Resources" }).click()
    await expect(
      page.locator('[data-testid="pi-resources-canvas"]')
    ).toBeVisible()
    await page.getByRole("tab", { name: "Workspace", exact: true }).click()
    await expect(
      page.locator('[data-testid="pi-workspace-canvas"]')
    ).toBeVisible()

    const textarea = page.locator('textarea[placeholder="Send a message..."]')
    await expect(textarea).toBeVisible()
    await textarea.fill("Start the first session")
    await page.keyboard.press("Enter")

    await expect(
      page.locator("text=Start the first session").first()
    ).toBeVisible()
    await expect(page.locator("text=First visit ready.")).toBeVisible({
      timeout: 10000,
    })

    expect(chatPostRequests).toBe(1)
    expect(sessionHydrationRequests).toBe(0)

    await expect
      .poll(() =>
        page.evaluate(() =>
          window.localStorage.getItem("fleet-pi-chat-sessions")
        )
      )
      .not.toBe(null)

    const storedSession = await page.evaluate(() => {
      const raw = window.localStorage.getItem("fleet-pi-chat-sessions")
      if (!raw) return null
      const parsed = JSON.parse(raw) as {
        normal?: { sessionFile?: string; sessionId?: string }
      }
      return parsed.normal ?? null
    })

    expect(storedSession).toMatchObject({
      sessionFile: MOCK_SESSION_FILE,
      sessionId: MOCK_SESSION_ID,
    })
  })

  test("sends message and streaming content appears", async ({ page }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockChatStream(page, {
      assistantText: "Hello! How can I help you today?",
    })

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    const textarea = page.locator('textarea[placeholder="Send a message..."]')
    await expect(textarea).toBeVisible()
    await textarea.click()
    await textarea.fill("Hello Pi")
    await page.keyboard.press("Enter")

    await expect(page.locator("text=Hello Pi").first()).toBeVisible()

    await expect(
      page.locator("text=Hello! How can I help you today?")
    ).toBeVisible({ timeout: 10000 })

    await expect(page.getByRole("button", { name: "Stop" })).not.toBeVisible()
    await textarea.fill("Follow up after done")
    await page.keyboard.press("Enter")
    await expect(
      page.locator("text=Follow up after done").first()
    ).toBeVisible()
  })

  test("updates suggestions based on the conversation context", async ({
    page,
  }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockChatStream(page, {
      assistantText: "I can help you explore the project and available skills.",
    })

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    const textarea = page.locator('textarea[placeholder="Send a message..."]')
    await textarea.fill("What can you do?")
    await page.keyboard.press("Enter")

    await expect(page.locator("text=What can you do?").first()).toBeVisible()
    await expect(page.locator('text=Find a skill "frontend"')).toBeVisible()
    await expect(page.locator("text=Read AGENTS.md")).toBeVisible()
    await expect(page.locator("text=Show workspace files")).toBeVisible()

    const frontendSuggestion = page.getByRole("button", {
      name: 'Find a skill "frontend"',
    })
    const agentsSuggestion = page.getByRole("button", {
      name: "Read AGENTS.md",
    })
    const frontendBox = await frontendSuggestion.boundingBox()
    const agentsBox = await agentsSuggestion.boundingBox()
    expect(frontendBox).not.toBeNull()
    expect(agentsBox).not.toBeNull()
    expect(agentsBox?.y ?? 0).toBeGreaterThan(frontendBox?.y ?? 0)
    const restingBackground = await frontendSuggestion.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    )
    await expect(frontendSuggestion).toHaveCSS("padding-left", "12px")
    await expect(frontendSuggestion).toHaveCSS("padding-right", "12px")
    await frontendSuggestion.hover()
    await expect
      .poll(async () =>
        frontendSuggestion.evaluate(
          (element) => getComputedStyle(element).backgroundColor
        )
      )
      .not.toBe(restingBackground)
  })

  test("reloads page and restores messages from session hydration", async ({
    page,
  }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockChatStream(page, {
      assistantText: "Hello! How can I help you today?",
    })

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    const textarea = page.locator('textarea[placeholder="Send a message..."]')
    await expect(textarea).toBeVisible()
    await textarea.click()
    await textarea.fill("Hello Pi")
    await page.keyboard.press("Enter")

    await expect(
      page.locator("text=Hello! How can I help you today?")
    ).toBeVisible({ timeout: 10000 })

    await mockChatSession(page)
    await page.reload()

    await expect(page.locator("text=Hello Pi").first()).toBeVisible({
      timeout: 10000,
    })

    await expect(
      page.locator("text=Hello! How can I help you today?")
    ).toBeVisible({ timeout: 10000 })
  })

  test("hydrates a pending session without tripping the UI error boundary", async ({
    page,
  }) => {
    await page.addInitScript(
      ({ sessionFile, sessionId }) => {
        window.localStorage.setItem(
          "fleet-pi-chat-sessions",
          JSON.stringify({
            normal: { sessionFile, sessionId },
            harness: {},
          })
        )
      },
      { sessionFile: MOCK_SESSION_FILE, sessionId: MOCK_SESSION_ID }
    )

    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockPendingChatSession(page)

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    await expect(
      page.locator("text=Continue the pending task").first()
    ).toBeVisible({
      timeout: 10000,
    })
    await expect(page.locator("text=Processing...")).toBeVisible({
      timeout: 10000,
    })
    await expect(page.locator("text=Something went wrong")).toHaveCount(0)
  })

  test("opens model picker and changes selection", async ({ page }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    const modelPicker = page.locator('[aria-label="Select model"]')
    await expect(modelPicker).toBeVisible()

    await expect(modelPicker).toContainText("Claude Sonnet 4.6")

    await modelPicker.click()

    const opusOption = page.getByRole("button", { name: /^Claude Opus 4\.6\b/ })
    await expect(opusOption).toBeVisible()
    await opusOption.click()
    await expect(opusOption).toBeHidden()

    await expect(modelPicker).toContainText("Claude Opus 4.6")
  })

  test("keeps conversations and New session header controls compact", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockWorkspaceTree(page)

    await page.goto("/")
    await page.waitForLoadState("networkidle")
    await expect(page.getByTestId("chat-shell")).toBeVisible()

    const workspaceTab = page.getByRole("tab", {
      name: "Workspace",
      exact: true,
    })
    await expect(workspaceTab).toBeVisible()
    await expect(workspaceTab).toBeEnabled()
    await workspaceTab.click()
    await expect(
      page.locator('[data-testid="pi-workspace-canvas"]')
    ).toBeVisible()
    await expect(
      page.locator(
        '[data-testid="pi-workspace-canvas"] [data-testid="workspace-tree"]'
      )
    ).toBeVisible()

    const conversationsButton = page.locator(
      '[aria-label="Open conversations"]'
    )
    const newSessionButton = page.locator('[aria-label="New session"]')
    await expect(conversationsButton).toBeVisible()
    await expect(newSessionButton).toBeVisible()

    const conversationsBox = await conversationsButton.boundingBox()
    const newSessionBox = await newSessionButton.boundingBox()
    expect(conversationsBox).not.toBeNull()
    expect(newSessionBox).not.toBeNull()
    expect(conversationsBox?.width ?? 0).toBeLessThanOrEqual(260)
    expect(
      (conversationsBox?.x ?? 0) + (conversationsBox?.width ?? 0)
    ).toBeLessThanOrEqual(newSessionBox?.x ?? 0)
    expect(
      (newSessionBox?.x ?? 0) -
        ((conversationsBox?.x ?? 0) + (conversationsBox?.width ?? 0))
    ).toBeLessThanOrEqual(12)

    await expect(
      newSessionButton.getByText("New session", { exact: true })
    ).toHaveCount(0)
    expect(newSessionBox?.width ?? 0).toBeLessThanOrEqual(48)
  })

  test("keeps New session icon-only on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    const newSessionButton = page.locator('[aria-label="New session"]')
    await expect(newSessionButton).toBeVisible()
    await expect(
      newSessionButton.getByText("New session", { exact: true })
    ).not.toBeVisible()
  })
})

test.describe("composer loading, deletion confirmation, and contrast", () => {
  test("shows loading models state and holds draft until models load", async ({
    page,
  }) => {
    let releaseModels: (() => void) | undefined
    const modelsGate = new Promise<void>((resolve) => {
      releaseModels = resolve
    })
    let chatPostCount = 0

    await page.route("/api/chat/models", async (route) => {
      await modelsGate
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(MOCK_MODELS),
      })
    })
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockChatStream(page, { assistantText: "Models loaded reply." })
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname === "/api/chat" &&
        request.method() === "POST"
      ) {
        chatPostCount += 1
      }
    })

    await page.goto("/")
    await expect(page.getByRole("tab", { name: "Pi Resources" })).toContainText(
      "15"
    )
    const modelPicker = page.getByRole("button", { name: "Select model" })
    await expect(modelPicker).toContainText("Loading models…")
    await modelPicker.click()
    await expect(page.getByText("Loading models…")).toHaveCount(2)
    await expect(page.getByText("No models configured yet.")).toHaveCount(0)
    await page.keyboard.press("Escape")

    const textarea = page.getByRole("textbox", { name: "Message", exact: true })
    const sendButton = page.getByRole("button", { name: "Send", exact: true })
    await textarea.fill("Hold this draft")
    await expect(sendButton).toBeDisabled()
    await page.keyboard.press("Enter")
    await expect(textarea).toHaveValue("Hold this draft")
    expect(chatPostCount).toBe(0)

    releaseModels?.()
    await expect(modelPicker).toContainText("Claude Sonnet 4.6")
    await expect(sendButton).toBeEnabled()
    await page.keyboard.press("Enter")
    await expect(page.getByText("Models loaded reply.")).toBeVisible({
      timeout: 10000,
    })
    expect(chatPostCount).toBe(1)
  })

  test("confirms before deleting a saved conversation", async ({ page }) => {
    let deleteCount = 0
    const savedSessions = [
      {
        id: "saved-session-1",
        path: MOCK_SESSION_FILE,
        cwd: "/fixtures/fleet-pi",
        name: "Alpha notes",
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
        messageCount: 2,
        firstMessage: "Alpha notes",
      },
    ]

    await mockChatModels(page)
    await mockChatResources(page)
    await mockChatNew(page)
    await page.route("/api/chat/sessions", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sessions: deleteCount === 0 ? savedSessions : [],
        }),
      })
    })
    await page.route("/api/chat/session?**", async (route) => {
      if (route.request().method() === "DELETE") {
        deleteCount += 1
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            sessionId: "saved-session-1",
            sessionFile: MOCK_SESSION_FILE,
          }),
        })
        return
      }
      await route.continue()
    })

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    const openDeleteDialog = async () => {
      await page.getByRole("button", { name: "Open conversations" }).click()
      await page
        .getByRole("button", { name: "Delete conversation Alpha notes" })
        .click({ force: true })
      await expect(page.getByText("Delete this conversation?")).toBeVisible()
    }

    await openDeleteDialog()
    expect(deleteCount).toBe(0)
    await page.getByRole("button", { name: "Cancel" }).click()
    await expect(page.getByText("Delete this conversation?")).toBeHidden()
    expect(deleteCount).toBe(0)

    await openDeleteDialog()
    await page.getByRole("button", { name: "Delete conversation" }).click()
    await expect.poll(() => deleteCount, { timeout: 5000 }).toBe(1)
    await expect(page.getByText("Conversation deleted")).toBeVisible()
    await page.getByRole("button", { name: "Open conversations" }).click()
    await expect(page.getByText("No saved conversations yet.")).toBeVisible()
  })

  test("meets WCAG AA contrast for placeholder and tool file names in light and dark themes", async ({
    page,
  }) => {
    await mockChatModels(page)
    await mockChatSessions(page)
    await mockChatResources(page)
    await mockChatStream(page, {
      assistantText: "Checked summary file.",
      toolParts: [
        {
          type: "tool-Read",
          toolCallId: "read-contrast-check",
          state: "output-available",
          input: { file_path: "agent-workspace/artifacts/reports/summary.md" },
          output: { content: "# Summary\n" },
        },
      ],
    })

    await page.goto("/")
    await page.waitForLoadState("networkidle")

    const textarea = page.getByRole("textbox", { name: "Message", exact: true })
    await textarea.fill("Check contrast")
    await page.keyboard.press("Enter")
    const fileRowDetail = page.getByRole("button", {
      name: "summary.md",
      exact: true,
    })
    await expect(fileRowDetail).toBeVisible({ timeout: 10000 })

    for (const isDark of [false, true]) {
      const ratios = await page.evaluate((dark) => {
        document.documentElement.classList.toggle("dark", dark)
        const canvas = document.createElement("canvas")
        canvas.width = 1
        canvas.height = 1
        const ctx = canvas.getContext("2d")
        if (!ctx) throw new Error("2D canvas unavailable")

        const parseRgb = (cssColor: string): [number, number, number] => {
          ctx.clearRect(0, 0, 1, 1)
          ctx.fillStyle = "#000000"
          ctx.fillStyle = cssColor
          ctx.fillRect(0, 0, 1, 1)
          const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
          return [r, g, b]
        }
        const luminance = ([r, g, b]: [number, number, number]) => {
          const channel = (v: number) => {
            const s = v / 255
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
          }
          return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
        }
        const contrastRatio = (fg: string, bg: string) => {
          const l1 = luminance(parseRgb(fg))
          const l2 = luminance(parseRgb(bg))
          const lighter = Math.max(l1, l2)
          const darker = Math.min(l1, l2)
          return (lighter + 0.05) / (darker + 0.05)
        }

        const rootStyle = getComputedStyle(document.documentElement)
        const detailEl = Array.from(document.querySelectorAll("button")).find(
          (el) => el.textContent.trim() === "summary.md"
        )
        if (!detailEl) throw new Error("summary.md detail button missing")

        return {
          placeholder: contrastRatio(
            rootStyle.getPropertyValue("--an-input-placeholder-color").trim(),
            rootStyle.getPropertyValue("--an-input-background").trim()
          ),
          toolFileName: contrastRatio(
            getComputedStyle(detailEl).color,
            rootStyle.getPropertyValue("--an-background").trim()
          ),
        }
      }, isDark)

      expect(
        ratios.placeholder,
        `placeholder contrast (dark=${isDark})`
      ).toBeGreaterThanOrEqual(4.5)
      expect(
        ratios.toolFileName,
        `tool file-name contrast (dark=${isDark})`
      ).toBeGreaterThanOrEqual(4.5)
    }
  })
})
