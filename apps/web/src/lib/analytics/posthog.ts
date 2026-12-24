/**
 * Client-side product analytics for the Fleet Pi chat app.
 *
 * The chat funnel (`chat_session_started` → `conversation_saved`) is captured
 * with posthog-js from the browser. `posthog-js` is dynamically imported only
 * when `VITE_PUBLIC_POSTHOG_KEY` is configured so unconfigured builds and
 * initial page paint never pay its bundle cost.
 */

type PostHogClient = typeof import("posthog-js").default
type QueuedAction = (client: PostHogClient) => void

const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com"
const MAX_PENDING_ACTIONS = 50

let posthogClient: PostHogClient | null = null
let loadPromise: Promise<PostHogClient | null> | null = null
const pendingActions: Array<QueuedAction> = []

function getPosthogKey(): string | undefined {
  const key: unknown = import.meta.env.VITE_PUBLIC_POSTHOG_KEY
  return typeof key === "string" && key.trim().length > 0 ? key : undefined
}

function getPosthogHost(): string {
  const host: unknown = import.meta.env.VITE_PUBLIC_POSTHOG_HOST
  return typeof host === "string" && host.trim().length > 0
    ? host
    : DEFAULT_POSTHOG_HOST
}

function isBrowser() {
  return typeof window !== "undefined"
}

function flushPendingActions(client: PostHogClient) {
  const actions = pendingActions.splice(0, pendingActions.length)
  for (const action of actions) {
    action(client)
  }
}

/**
 * Lazily load and initialize posthog-js once, in the browser, when a key is
 * configured. Safe to call repeatedly — subsequent calls are ignored.
 */
export function initAnalytics() {
  const key = getPosthogKey()
  if (!isBrowser() || !key) return
  if (posthogClient || loadPromise) return

  const host = getPosthogHost()
  loadPromise = import("posthog-js")
    .then((module) => {
      const client = module.default
      client.init(key, {
        api_host: host,
        capture_pageview: true,
        capture_pageleave: true,
        person_profiles: "identified_only",
      })
      posthogClient = client
      flushPendingActions(client)
      return client
    })
    .catch(() => {
      loadPromise = null
      pendingActions.length = 0
      return null
    })
}

function runWithAnalytics(action: QueuedAction) {
  if (!isBrowser() || !getPosthogKey()) return
  if (posthogClient) {
    action(posthogClient)
    return
  }
  if (pendingActions.length >= MAX_PENDING_ACTIONS) {
    pendingActions.shift()
  }
  pendingActions.push(action)
  initAnalytics()
}

/** Associate subsequent events with a signed-in user. */
export function identifyAnalyticsUser(user: {
  id: string
  email?: string | null
  name?: string | null
}) {
  runWithAnalytics((client) => {
    client.identify(user.id, {
      email: user.email ?? undefined,
      name: user.name ?? undefined,
    })
  })
}

/** Clear the identity on sign-out so the next user starts fresh. */
export function resetAnalytics() {
  runWithAnalytics((client) => {
    client.reset()
  })
}

function capture(event: string, properties?: Record<string, unknown>) {
  runWithAnalytics((client) => {
    client.capture(event, properties)
  })
}

/**
 * A chat session began — fired when the first prompt of a fresh session is
 * sent. `prompt_length` is the character length of that opening prompt.
 */
export function captureChatSessionStarted(input: {
  promptLength: number
  sessionId?: string
}) {
  capture("chat_session_started", {
    prompt_length: input.promptLength,
    session_id: input.sessionId,
  })
}

/**
 * A conversation was saved — fired when an assistant turn completes and the
 * session is persisted. `message_count` is the total messages at save time.
 */
export function captureConversationSaved(input: {
  messageCount: number
  sessionId?: string
}) {
  capture("conversation_saved", {
    message_count: input.messageCount,
    session_id: input.sessionId,
  })
}
