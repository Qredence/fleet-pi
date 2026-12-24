import { existsSync, statSync } from "node:fs"
import { resolve } from "node:path"

import { Pool } from "@neondatabase/serverless"

import {
  requiresAuthenticatedMirrorOwner,
  shouldFailClosedOnMirrorError,
} from "../deployment/trust-zone"
import { logger } from "../logger"
import { isDeployedChatRuntimeSurface } from "../pi/runtime/deployed-chat-runtime"
import { resolveHostedUserSessionDir } from "../pi/session-paths"
import {
  isInRequestScope,
  onRequestScopeCleanup,
  requestScoped,
} from "../runtime/request-scope"

import { resolveChatDatabaseUrl } from "./chat-database-url"
import {
  CHAT_RUNTIME_ROLE_SQL,
  chatRuntimeRoleBypassesRls,
  chatRuntimeRoleLabel,
} from "./chat-postgres-session-owner-fn"
import { isPiSessionDeleted } from "./pi-session-tombstones"
import {
  isSessionAccessAllowed,
  isSessionOwnershipStatus,
} from "./session-ownership"

export type PostgresQueryClient = {
  query: <T = Record<string, unknown>>(
    sql: string,
    params?: Array<unknown>
  ) => Promise<{ rows: Array<T> }>
}

let sharedPool: InstanceType<typeof Pool> | undefined
let chatRuntimeRoleCheck: Promise<void> | undefined
let verifiedRoleConnectionString: string | undefined

const REQUEST_ROLE_CHECK_KEY = Symbol("fleet-pi.chat-runtime-role-check")

export function resetChatRuntimeRoleCheckForTests() {
  chatRuntimeRoleCheck = undefined
  verifiedRoleConnectionString = undefined
}

async function runChatRuntimeRoleCheck(
  pool: Pick<InstanceType<typeof Pool>, "query">,
  connectionString: string | undefined
): Promise<void> {
  const result = await pool.query<{
    rolname: string
    rolbypassrls: boolean
    rolsuper: boolean
  }>(CHAT_RUNTIME_ROLE_SQL)
  const row = result.rows[0]
  if (chatRuntimeRoleBypassesRls(row)) {
    const roleName = chatRuntimeRoleLabel(row)
    throw new Error(
      `Chat runtime role "${roleName}" bypasses row-level security. Set FLEET_PI_CHAT_DATABASE_URL to the non-owner fleet_pi_app role.`
    )
  }
  if (connectionString) {
    verifiedRoleConnectionString = connectionString
  }
}

export async function assertChatRuntimeRole(
  pool: Pick<InstanceType<typeof Pool>, "query">
) {
  if (!shouldFailClosedOnMirrorError()) return

  const connectionString = resolveChatDatabaseUrl()
  if (connectionString && verifiedRoleConnectionString === connectionString) {
    return
  }

  // On Cloudflare Workers (inside a request scope), never share an in-flight
  // I/O promise across requests; scope pending checks to the active request
  // and retain only the verified connection-string marker across requests.
  if (isInRequestScope()) {
    const holder = requestScoped<{ promise?: Promise<void> }>(
      REQUEST_ROLE_CHECK_KEY,
      () => ({})
    )
    if (holder) {
      holder.promise ??= runChatRuntimeRoleCheck(pool, connectionString).catch(
        (error: unknown) => {
          holder.promise = undefined
          throw error
        }
      )
      await holder.promise
      return
    }
  }

  if (!chatRuntimeRoleCheck) {
    chatRuntimeRoleCheck = runChatRuntimeRoleCheck(
      pool,
      connectionString
    ).catch((error: unknown) => {
      chatRuntimeRoleCheck = undefined
      throw error
    })
  }

  await chatRuntimeRoleCheck
}

export function isPiSessionMirrorEnabled() {
  return Boolean(resolveChatDatabaseUrl())
}

const REQUEST_POOL_KEY = Symbol("fleet-pi.chat-postgres-pool")

function createChatPostgresPool(connectionString: string) {
  return new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  })
}

export function getChatPostgresPool(): InstanceType<typeof Pool> | undefined {
  const connectionString = resolveChatDatabaseUrl()
  if (!connectionString) return undefined
  // Cloudflare Workers: I/O objects cannot cross requests, so use one pool
  // per request (request-scope.ts) and end it via waitUntil on completion.
  const requestPool = requestScoped(REQUEST_POOL_KEY, () => {
    const pool = createChatPostgresPool(connectionString)
    onRequestScopeCleanup(() => pool.end().catch(() => undefined))
    return pool
  })
  if (requestPool) return requestPool
  if (!sharedPool) {
    // Resident module-scope pool per Neon best practice: reuse the same pool
    // across requests instead of tearing it down after each deploy cycle.
    sharedPool = createChatPostgresPool(connectionString)
    logger.debug("[pi-session-ownership-db] PostgreSQL pool created")
  }
  return sharedPool
}

export function assertMirrorOwnerForPersistence(userId?: string) {
  if (!requiresAuthenticatedMirrorOwner()) {
    return
  }

  if (!userId) {
    throw new Error(
      "Authenticated owner is required to persist Pi sessions on Cloudflare."
    )
  }
}

export async function setLocalUserId(
  client: PostgresQueryClient,
  userId: string
) {
  await client.query("SELECT set_config('app.current_user_id', $1, true)", [
    userId,
  ])
}

export async function withUserContext<T>(
  pool: InstanceType<typeof Pool>,
  userId: string | undefined,
  operation: (client: PostgresQueryClient) => Promise<T>
): Promise<T> {
  await assertChatRuntimeRole(pool)
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    try {
      if (userId) {
        await setLocalUserId(client, userId)
      }
      const result = await operation(client)
      await client.query("COMMIT")
      return result
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    }
  } finally {
    client.release()
  }
}

export async function lookupSessionOwnershipStatus(
  sessionId: string,
  userId: string
): Promise<string | undefined> {
  const pool = getChatPostgresPool()
  if (!pool) return undefined

  await assertChatRuntimeRole(pool)
  const result = await pool.query<{ status: string }>(
    "SELECT fleet_pi_check_session_owner($1, $2) AS status",
    [sessionId, userId]
  )

  return result.rows[0]?.status
}

export async function lookupSessionIdBySessionFile(
  sessionFile: string
): Promise<string | undefined> {
  const pool = getChatPostgresPool()
  if (!pool) return undefined

  const result = await pool.query<{ session_id: string | null }>(
    "SELECT fleet_pi_lookup_session_id_by_file($1) AS session_id",
    [sessionFile]
  )

  return result.rows[0]?.session_id ?? undefined
}

export function isUserScopedEphemeralSessionFile(
  sessionFile: string,
  userId: string
) {
  if (!isDeployedChatRuntimeSurface()) return false

  const normalized = resolve(sessionFile)
  const userPrefix = resolveHostedUserSessionDir(userId)
  if (normalized === userPrefix || !normalized.startsWith(`${userPrefix}/`)) {
    return false
  }
  if (!normalized.endsWith(".jsonl")) {
    return false
  }

  try {
    return existsSync(normalized) && statSync(normalized).isFile()
  } catch {
    return false
  }
}

export async function verifySessionOwnership(
  sessionId: string,
  userId: string,
  options: { sessionFile?: string } = {}
): Promise<boolean> {
  if (!isPiSessionMirrorEnabled()) return true

  const failClosedOnError = shouldFailClosedOnMirrorError()
  const pool = getChatPostgresPool()
  if (!pool) return failClosedOnError ? false : true

  // Retry with exponential backoff for transient errors
  let lastError: unknown
  const maxRetries = 3
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const status = await lookupSessionOwnershipStatus(sessionId, userId)
      if (!status || !isSessionOwnershipStatus(status)) {
        logger.warn(
          { sessionId, userId, attempt, status },
          "[pi-session-mirror] unexpected session ownership status"
        )
        return failClosedOnError ? false : true
      }

      if (isSessionAccessAllowed(status, { denyMissing: failClosedOnError })) {
        return true
      }

      if (
        status === "missing" &&
        failClosedOnError &&
        options.sessionFile &&
        !isPiSessionDeleted(sessionId) &&
        isUserScopedEphemeralSessionFile(options.sessionFile, userId)
      ) {
        return true
      }

      return false
    } catch (error) {
      lastError = error
      logger.warn(
        { error, sessionId, userId, attempt },
        "[pi-session-mirror] failed to verify session ownership, retrying..."
      )

      if (attempt < maxRetries - 1) {
        // Exponential backoff: 100ms, 200ms, 400ms
        await new Promise((done) =>
          setTimeout(done, 100 * Math.pow(2, attempt))
        )
      }
    }
  }

  // After all retries exhausted, log and apply fail-closed policy
  logger.error(
    { sessionId, userId, error: lastError },
    "[pi-session-mirror] ownership verification failed after retries"
  )
  return failClosedOnError ? false : true
}

export async function verifyRunOwnership(
  runId: string,
  userId: string
): Promise<boolean> {
  if (!isPiSessionMirrorEnabled()) return true

  const pool = getChatPostgresPool()
  if (!pool) return !shouldFailClosedOnMirrorError()

  const failClosedOnError = shouldFailClosedOnMirrorError()

  try {
    const result = await withUserContext(pool, userId, async (client) =>
      client.query<{ id: string }>(
        `
          SELECT r.id
          FROM pi_runs AS r
          JOIN pi_sessions AS s ON s.id = r.session_id
          WHERE r.id = $1 AND s.user_id = $2
          LIMIT 1
        `,
        [runId, userId]
      )
    )
    return result.rows.length > 0
  } catch (error) {
    logger.warn(
      { error, runId, userId },
      "[pi-session-mirror] failed to verify run ownership"
    )
    return failClosedOnError ? false : true
  }
}

export type OwnedMirrorSessionRow = {
  id: string
  user_id: string | null
  session_file_path: string
  cwd: string
  version: number
  leaf_entry_id: string | null
  parent_session_file_path: string | null
  name: string | null
}

export type OwnedMirrorSessionLookup = {
  sessionId?: string
  sessionFile?: string
  userId: string
  columns?: "minimal" | "full"
}

type MinimalOwnedMirrorSessionRow = {
  id: string
  session_file_path: string
}

export async function resolveOwnedMirrorSession(
  input: OwnedMirrorSessionLookup & { columns: "minimal" }
): Promise<MinimalOwnedMirrorSessionRow | undefined>
export async function resolveOwnedMirrorSession(
  input: OwnedMirrorSessionLookup & { columns?: "full" }
): Promise<OwnedMirrorSessionRow | undefined>
export async function resolveOwnedMirrorSession(
  input: OwnedMirrorSessionLookup
): Promise<OwnedMirrorSessionRow | MinimalOwnedMirrorSessionRow | undefined> {
  const pool = getChatPostgresPool()
  if (!pool) return undefined

  const columns = input.columns ?? "full"
  const selectColumns =
    columns === "minimal"
      ? "id, session_file_path"
      : `
          id,
          user_id,
          session_file_path,
          cwd,
          version,
          leaf_entry_id,
          parent_session_file_path,
          name
        `

  if (input.sessionId) {
    const status = await lookupSessionOwnershipStatus(
      input.sessionId,
      input.userId
    )
    if (!status || !isSessionOwnershipStatus(status)) {
      return undefined
    }
    if (
      !isSessionAccessAllowed(status, {
        denyMissing: shouldFailClosedOnMirrorError(),
      })
    ) {
      return undefined
    }
  }

  return withUserContext(pool, input.userId, async (client) => {
    if (input.sessionId) {
      const result = await client.query<
        OwnedMirrorSessionRow | MinimalOwnedMirrorSessionRow
      >(
        `
          SELECT ${selectColumns}
          FROM pi_sessions
          WHERE id = $1 AND user_id = $2
          LIMIT 1
        `,
        [input.sessionId, input.userId]
      )
      return result.rows[0]
    }

    if (!input.sessionFile) {
      return undefined
    }

    const result = await client.query<
      OwnedMirrorSessionRow | MinimalOwnedMirrorSessionRow
    >(
      `
        SELECT ${selectColumns}
        FROM pi_sessions
        WHERE session_file_path = $1 AND user_id = $2
        LIMIT 1
      `,
      [input.sessionFile, input.userId]
    )
    return result.rows[0]
  })
}

/** On conflict, never assign user_id to a previously ownerless row. */
export const PI_SESSION_USER_ID_ON_CONFLICT_SQL =
  "user_id = pi_sessions.user_id"
