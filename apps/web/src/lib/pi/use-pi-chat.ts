import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"

import { chatClient } from "./chat-client"
import { EMPTY_QUEUE_STATE } from "./chat-stream-state"
import { isDurableSessionId } from "./durable/durable-session"
import { isPlanDecisionToolCall } from "./plan-state"
import { getChatSessionScope } from "./use-chat-storage"
import {
  failChatRequest,
  runForbiddenSessionRecovery,
} from "./use-pi-chat-forbidden-session"
import { usePiChatMessaging } from "./use-pi-chat-messaging"
import {
  enhancePlanDecisionMessages,
  resolvePlanDecisionMessages,
} from "./use-pi-chat-plan-decisions"

import type { ChatClient } from "./chat-client"
import type { QueueState } from "./chat-fetch"
import type {
  ChatMode,
  ChatModelSelection,
  ChatPermissionMode,
  ChatPlanAction,
  ChatQuestionAnswer,
  ChatSessionInfo,
  ChatSessionMetadata,
  ChatUsageSnapshot,
} from "@workspace/pi-protocol/chat-protocol"
import type { ChatMessage, ChatStatus } from "@workspace/pi-protocol/chat-types"

export type SendMessageInput = {
  text: string
  mode?: ChatMode
  planAction?: ChatPlanAction
}

export type UsePiChatOptions = {
  client?: ChatClient
  initialSessionMetadata: ChatSessionMetadata
  onModeChange?: (mode: ChatMode) => void
  persistSession: (metadata: ChatSessionMetadata) => void
  hostedAgentOnly?: boolean
  /** Active tool permission mode (`manual` | `auto` | `full`). */
  permissionMode?: ChatPermissionMode
  /** Saved Settings › Agent loop steering mode. */
  steeringMode?: string
}

function syncRef<T>(ref: { current: T }, set: (value: T) => void, value: T) {
  ref.current = value
  set(value)
}

async function removeChatSession(input: {
  client: ChatClient
  session: ChatSessionInfo
  current: { current: ChatSessionMetadata }
  setSessions: (
    updater: (current: Array<ChatSessionInfo>) => Array<ChatSessionInfo>
  ) => void
  startNewSession: (options?: { silent?: boolean }) => Promise<void>
  refreshSessions: () => Promise<void>
}) {
  const {
    client,
    session,
    current,
    setSessions,
    startNewSession,
    refreshSessions,
  } = input
  const metadata: ChatSessionMetadata = {
    sessionId: session.id,
    sessionFile:
      isDurableSessionId(session.id) || !session.path
        ? undefined
        : session.path,
  }
  const isActive =
    current.current.sessionId === session.id ||
    (Boolean(session.path) && current.current.sessionFile === session.path)

  try {
    await client.deleteSession(metadata)
    setSessions((existing) => existing.filter((item) => item.id !== session.id))
    if (isActive) {
      await startNewSession({ silent: true })
    }
    await refreshSessions()
    toast.success("Conversation deleted")
  } catch (err) {
    toast.error(
      err instanceof Error ? err.message : "Could not delete conversation."
    )
  }
}

async function removeArchivedSession(
  client: ChatClient,
  sessionId: string,
  current: { current: ChatSessionMetadata },
  startNewSession: () => Promise<void>,
  refreshSessions: () => Promise<void>
) {
  const metadata = current.current
  if (!metadata.archived || metadata.sessionId !== sessionId) return
  try {
    await client.deleteSession(metadata)
    if (current.current === metadata) await startNewSession()
    await refreshSessions()
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Archive deletion failed.")
  }
}

function approveHostedTool(
  client: ChatClient,
  sessionId: string | undefined,
  input: { callId: string; decision: "approve" | "reject" }
) {
  if (!sessionId) return Promise.resolve({ ok: false })
  return client.decideToolApproval({
    sessionId,
    callId: input.callId,
    decision: input.decision,
  })
}

async function forkHostedSession(input: {
  client: ChatClient
  sessionId: string | undefined
  inFlight: { current: boolean }
  setForking: (forking: boolean) => void
  resumeSession: (
    metadata: ChatSessionMetadata,
    notice: string
  ) => Promise<void>
  setError: (error: Error) => void
  setStatus: (status: ChatStatus) => void
}) {
  if (input.inFlight.current || !input.sessionId) return
  input.inFlight.current = true
  input.setForking(true)
  try {
    const forked = await input.client.forkSession({
      sessionId: input.sessionId,
    })
    await input.resumeSession(
      { sessionId: forked.sessionId },
      "Conversation forked"
    )
  } catch (err) {
    const nextError = err instanceof Error ? err : new Error(String(err))
    input.setError(nextError)
    input.setStatus("error")
    toast.error(nextError.message)
  } finally {
    input.inFlight.current = false
    input.setForking(false)
  }
}

async function beginChatSession(input: {
  hostedAgentOnly: boolean
  abortHosted: () => void
  client: ChatClient
  setStatus: (status: "ready") => void
  setError: (error: null) => void
  setSessionMetadataSynced: (metadata: ChatSessionMetadata) => void
  setMessagesSynced: (messages: Array<ChatMessage>) => void
  setQueueSynced: (queue: QueueState) => void
  setActivityLabelSynced: (label: string | undefined) => void
  setPlanLabelSynced: (label: string | undefined) => void
  setUsageSynced: (usage: ChatUsageSnapshot | undefined) => void
  refreshSessions: () => Promise<void>
  silent?: boolean
}) {
  if (input.hostedAgentOnly) {
    input.abortHosted()
    input.setStatus("ready")
    input.setError(null)
    input.setSessionMetadataSynced({})
    input.setMessagesSynced([])
    input.setQueueSynced(EMPTY_QUEUE_STATE)
    input.setActivityLabelSynced(undefined)
    input.setPlanLabelSynced(undefined)
    input.setUsageSynced(undefined)
    if (!input.silent) toast.success("New session started")
    return
  }
  const result = await input.client.createSession()
  input.setSessionMetadataSynced(result.session)
  input.setMessagesSynced([])
  input.setQueueSynced(EMPTY_QUEUE_STATE)
  input.setActivityLabelSynced(undefined)
  input.setPlanLabelSynced(undefined)
  input.setUsageSynced(undefined)
  if (!input.silent) toast.success("New session started")
  await input.refreshSessions()
}

async function resumeChatSession(input: {
  client: ChatClient
  hostedAgentOnly: boolean
  metadata: ChatSessionMetadata
  notice: string
  abortRef: { current: AbortController | null }
  followUpAbortRef: { current: AbortController | null }
  setStatus: (status: ChatStatus) => void
  setError: (error: Error | null) => void
  setSessionMetadataSynced: (metadata: ChatSessionMetadata) => void
  setMessagesSynced: (messages: Array<ChatMessage>) => void
  setQueueSynced: (queue: QueueState) => void
  setActivityLabelSynced: (label: string | undefined) => void
  setPlanLabelSynced: (label: string | undefined) => void
  setUsageSynced: (usage: ChatUsageSnapshot | undefined) => void
  attachHostedSession: (sessionId: string) => void
  refreshSessions: () => Promise<void>
  recoverFromForbiddenSession: () => Promise<void>
}) {
  try {
    const result = await input.client.resumeSession(input.metadata)
    if (input.hostedAgentOnly) {
      input.abortRef.current?.abort()
      input.followUpAbortRef.current?.abort()
      input.setStatus("ready")
      input.setError(null)
    }
    input.setSessionMetadataSynced(result.session)
    input.setMessagesSynced(result.messages)
    input.setQueueSynced(EMPTY_QUEUE_STATE)
    input.setActivityLabelSynced(
      result.sessionReset ? "Started a fresh Pi session" : undefined
    )
    input.setPlanLabelSynced(undefined)
    input.setUsageSynced(undefined)
    if (input.hostedAgentOnly && isDurableSessionId(result.session.sessionId)) {
      input.attachHostedSession(result.session.sessionId)
    }
    toast.success(input.notice)
    await input.refreshSessions()
  } catch (err) {
    await failChatRequest(err, input.recoverFromForbiddenSession, {
      setError: input.setError,
      setStatus: input.setStatus,
    })
  }
}

function stopChatSession(input: {
  hostedAgentOnly: boolean
  client: ChatClient
  sessionMetadataRef: { current: ChatSessionMetadata }
  abortRef: { current: AbortController | null }
  followUpAbortRef: { current: AbortController | null }
  setQueueSynced: (queue: QueueState) => void
  setActivityLabelSynced: (label: string | undefined) => void
  setStatus: (status: ChatStatus) => void
}) {
  const metadata = input.sessionMetadataRef.current
  if (input.hostedAgentOnly) {
    releaseAbortController(input.abortRef)
    releaseAbortController(input.followUpAbortRef)
    input.setQueueSynced(EMPTY_QUEUE_STATE)
    input.setActivityLabelSynced(undefined)
    input.setStatus("ready")
    if (!isDurableSessionId(metadata.sessionId)) return
    void input.client.abortSession(metadata).catch((err) => {
      toast.error(
        err instanceof Error ? err.message : "Could not stop the hosted turn."
      )
    })
    return
  }
  void input.client.abortSession(metadata).catch(() => undefined)
  releaseAbortController(input.abortRef)
  releaseAbortController(input.followUpAbortRef)
  input.setStatus("ready")
  input.setQueueSynced(EMPTY_QUEUE_STATE)
  input.setActivityLabelSynced(undefined)
}

function releaseAbortController(controller: {
  current: AbortController | null
}) {
  controller.current?.abort()
  controller.current = null
}

export function usePiChat(
  model: ChatModelSelection | undefined,
  mode: ChatMode,
  options: UsePiChatOptions
) {
  const {
    client = chatClient,
    initialSessionMetadata,
    onModeChange,
    persistSession,
    hostedAgentOnly = false,
    permissionMode,
    steeringMode,
  } = options
  const [messages, setMessages] = useState<Array<ChatMessage>>([])
  const [status, setStatus] = useState<ChatStatus>("ready")
  const [error, setError] = useState<Error | null>(null)
  const [sessionMetadata, setSessionMetadata] = useState<ChatSessionMetadata>(
    () => initialSessionMetadata
  )
  const [sessions, setSessions] = useState<Array<ChatSessionInfo>>([])
  const [activityLabel, setActivityLabel] = useState<string | undefined>()
  const [planLabel, setPlanLabel] = useState<string | undefined>()
  const [usage, setUsage] = useState<ChatUsageSnapshot | undefined>()
  const [queue, setQueue] = useState<QueueState>(EMPTY_QUEUE_STATE)
  const [forking, setForking] = useState(false)
  const sessionScope = getChatSessionScope(mode)
  const initialSessionMetadataRef = useRef(initialSessionMetadata)
  const messagesRef = useRef(messages)
  const sessionMetadataRef = useRef(sessionMetadata)
  const activityLabelRef = useRef(activityLabel)
  const planLabelRef = useRef(planLabel)
  const usageRef = useRef(usage)
  const queueRef = useRef(queue)
  const abortRef = useRef<AbortController | null>(null)
  const followUpAbortRef = useRef<AbortController | null>(null)
  const forkInFlight = useRef(false)
  const sendMessageRef = useRef<(input: SendMessageInput) => Promise<void>>(
    () => Promise.resolve()
  )
  const setMessagesSynced = useCallback(
    (
      updater:
        | Array<ChatMessage>
        | ((current: Array<ChatMessage>) => Array<ChatMessage>)
    ) => {
      const next =
        typeof updater === "function" ? updater(messagesRef.current) : updater
      messagesRef.current = next
      setMessages(next)
    },
    []
  )

  const setSessionMetadataSynced = useCallback(
    (metadata: ChatSessionMetadata) => {
      if (
        sessionMetadataRef.current.sessionFile === metadata.sessionFile &&
        sessionMetadataRef.current.sessionId === metadata.sessionId &&
        sessionMetadataRef.current.archived === metadata.archived
      ) {
        return
      }

      sessionMetadataRef.current = metadata
      setSessionMetadata(metadata)
      persistSession(metadata)
    },
    [persistSession]
  )

  const setActivityLabelSynced = useCallback(
    (nextLabel: string | undefined) => {
      activityLabelRef.current = nextLabel
      setActivityLabel(nextLabel)
    },
    []
  )

  const setPlanLabelSynced = useCallback((nextLabel: string | undefined) => {
    planLabelRef.current = nextLabel
    setPlanLabel(nextLabel)
  }, [])

  const setUsageSynced = useCallback(
    (nextUsage: ChatUsageSnapshot | undefined) =>
      syncRef(usageRef, setUsage, nextUsage),
    []
  )

  const setQueueSynced = useCallback((nextQueue: QueueState) => {
    queueRef.current = nextQueue
    setQueue(nextQueue)
  }, [])

  const refreshSessions = useCallback(async () => {
    const nextSessions = await client.listSessions()
    setSessions(nextSessions)
  }, [client])

  const recoverFromForbiddenSession = useCallback(
    () =>
      runForbiddenSessionRecovery({
        client,
        refreshSessions,
        setActivityLabelSynced,
        setError,
        setMessagesSynced,
        setPlanLabelSynced,
        setQueueSynced,
        setSessionMetadataSynced,
        setStatus,
      }),
    [
      client,
      refreshSessions,
      setActivityLabelSynced,
      setMessagesSynced,
      setPlanLabelSynced,
      setQueueSynced,
      setSessionMetadataSynced,
    ]
  )

  const submitQuestionAnswer = useCallback(
    async ({
      toolCallId,
      answer,
    }: {
      toolCallId?: string
      answer: ChatQuestionAnswer
    }) => {
      if (sessionMetadataRef.current.archived) return { ok: false }
      const result = await client.answerQuestion({
        sessionFile: sessionMetadataRef.current.sessionFile,
        sessionId: sessionMetadataRef.current.sessionId,
        toolCallId,
        answer,
      })

      if (result.mode) {
        onModeChange?.(result.mode)
      }
      if (result.ok && isPlanDecisionToolCall(toolCallId)) {
        setMessagesSynced((current) =>
          resolvePlanDecisionMessages(current, toolCallId, answer)
        )
      }
      if (result.message) {
        await sendMessageRef.current({
          text: result.message,
          mode: result.mode,
          planAction: result.planAction,
        })
      }

      return result
    },
    [client, onModeChange]
  )

  const enhanceMessages = useCallback(
    (currentMessages: Array<ChatMessage>) =>
      enhancePlanDecisionMessages(currentMessages, submitQuestionAnswer),
    [submitQuestionAnswer]
  )

  const { sendMessage, observeHostedSession } = usePiChatMessaging({
    abortRef,
    followUpAbortRef,
    activityLabelRef,
    client,
    hostedAgentOnly,
    messagesRef,
    mode,
    model,
    permissionMode,
    planLabelRef,
    usageRef,
    queueRef,
    recoverFromForbiddenSession,
    refreshSessions,
    sessionMetadataRef,
    setActivityLabelSynced,
    setError,
    setMessagesSynced,
    setPlanLabelSynced,
    setUsageSynced,
    setQueueSynced,
    setSessionMetadataSynced,
    setStatus,
    status,
    steeringMode,
  })

  const attachHostedSession = useCallback(
    (sessionId: string) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      setStatus("submitted")
      void observeHostedSession(sessionId, controller.signal)
        .catch(async (err) => {
          if (controller.signal.aborted) return
          await failChatRequest(err, recoverFromForbiddenSession, {
            setError,
            setStatus,
          })
        })
        .finally(() => {
          if (abortRef.current === controller) abortRef.current = null
        })
    },
    [observeHostedSession, recoverFromForbiddenSession]
  )

  useEffect(() => {
    initialSessionMetadataRef.current = initialSessionMetadata
  }, [initialSessionMetadata])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      followUpAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    void refreshSessions().catch((err) => {
      const nextError = err instanceof Error ? err : new Error(String(err))
      setError(nextError)
      toast.error(nextError.message)
    })
  }, [refreshSessions])

  useEffect(() => {
    // Refs rather than `let`: React Compiler's immutability rule flags a
    // render-scope binding reassigned inside the effect's cleanup/callbacks.
    const cancelledRef = { current: false }
    const loadActiveSession = async () => {
      abortRef.current?.abort()
      abortRef.current = null
      followUpAbortRef.current?.abort()
      followUpAbortRef.current = null
      setStatus("ready")
      setError(null)
      setQueueSynced(EMPTY_QUEUE_STATE)
      setActivityLabelSynced(undefined)
      setPlanLabelSynced(undefined)
      setUsageSynced(undefined)
      setMessagesSynced([])

      const storedSession = initialSessionMetadataRef.current
      const hasStoredSession =
        storedSession.sessionFile || storedSession.sessionId
      if (!hasStoredSession) {
        setSessionMetadataSynced({})
        return
      }

      if (
        hostedAgentOnly &&
        !storedSession.sessionFile &&
        isDurableSessionId(storedSession.sessionId)
      ) {
        setSessionMetadataSynced(storedSession)
        attachHostedSession(storedSession.sessionId)
        return
      }

      const result = await client.loadSession(storedSession)
      if (cancelledRef.current) return
      setSessionMetadataSynced(result.session)
      setMessagesSynced(result.messages)
      setActivityLabelSynced(
        result.sessionReset ? "Started a fresh Pi session" : undefined
      )
    }

    void loadActiveSession().catch(async (err) => {
      if (cancelledRef.current) return
      await failChatRequest(err, recoverFromForbiddenSession, {
        setError,
        setStatus,
      })
    })

    return () => {
      cancelledRef.current = true
    }
  }, [
    attachHostedSession,
    client,
    hostedAgentOnly,
    sessionScope,
    setActivityLabelSynced,
    setMessagesSynced,
    setPlanLabelSynced,
    setQueueSynced,
    setSessionMetadataSynced,
    setUsageSynced,
    recoverFromForbiddenSession,
  ])

  const stop = useCallback(
    () =>
      stopChatSession({
        hostedAgentOnly,
        client,
        sessionMetadataRef,
        abortRef,
        followUpAbortRef,
        setQueueSynced,
        setActivityLabelSynced,
        setStatus,
      }),
    [client, hostedAgentOnly, setActivityLabelSynced, setQueueSynced]
  )

  const startNewSession = useCallback(
    (startOptions?: { silent?: boolean }) =>
      beginChatSession({
        hostedAgentOnly,
        abortHosted: () =>
          [abortRef, followUpAbortRef].forEach(releaseAbortController),
        client,
        setStatus,
        setError,
        setSessionMetadataSynced,
        setMessagesSynced,
        setQueueSynced,
        setActivityLabelSynced,
        setPlanLabelSynced,
        setUsageSynced,
        refreshSessions,
        silent: startOptions?.silent,
      }),
    [
      client,
      hostedAgentOnly,
      refreshSessions,
      setActivityLabelSynced,
      setMessagesSynced,
      setPlanLabelSynced,
      setQueueSynced,
      setSessionMetadataSynced,
      setUsageSynced,
    ]
  )

  const resumeSession = useCallback(
    (metadata: ChatSessionMetadata, notice = "Session resumed") =>
      resumeChatSession({
        client,
        hostedAgentOnly,
        metadata,
        notice,
        abortRef,
        followUpAbortRef,
        setStatus,
        setError,
        setSessionMetadataSynced,
        setMessagesSynced,
        setQueueSynced,
        setActivityLabelSynced,
        setPlanLabelSynced,
        setUsageSynced,
        attachHostedSession,
        refreshSessions,
        recoverFromForbiddenSession,
      }),
    [
      attachHostedSession,
      client,
      hostedAgentOnly,
      recoverFromForbiddenSession,
      refreshSessions,
      setActivityLabelSynced,
      setMessagesSynced,
      setPlanLabelSynced,
      setQueueSynced,
      setSessionMetadataSynced,
      setUsageSynced,
    ]
  )

  const deleteSession = useCallback(
    (session: ChatSessionInfo) =>
      removeChatSession({
        client,
        session,
        current: sessionMetadataRef,
        setSessions,
        startNewSession,
        refreshSessions,
      }),
    [client, refreshSessions, startNewSession]
  )

  const deleteArchivedSession = (sessionId: string) =>
    removeArchivedSession(
      client,
      sessionId,
      sessionMetadataRef,
      startNewSession,
      refreshSessions
    )

  const forkSession = useCallback(
    () =>
      forkHostedSession({
        client,
        sessionId: sessionMetadata.sessionId,
        inFlight: forkInFlight,
        setForking,
        resumeSession,
        setError,
        setStatus,
      }),
    [client, resumeSession, sessionMetadata.sessionId]
  )

  useEffect(() => {
    sendMessageRef.current = sendMessage
  }, [sendMessage])

  const enhancedMessages = useMemo(
    () => (sessionMetadata.archived ? messages : enhanceMessages(messages)),
    [messages, enhanceMessages, sessionMetadata.archived]
  )

  return {
    activityLabel,
    answerQuestion: submitQuestionAnswer,
    deleteArchivedSession,
    deleteSession,
    error,
    messages: enhancedMessages,
    planLabel,
    usage,
    decideToolApproval: (input: {
      callId: string
      decision: "approve" | "reject"
    }) =>
      approveHostedTool(client, sessionMetadataRef.current.sessionId, input),
    queue,
    forkSession,
    forking,
    refreshSessions,
    resumeSession,
    sendMessage,
    sessionMetadata,
    sessions,
    setError,
    startNewSession,
    status,
    stop,
  }
}
