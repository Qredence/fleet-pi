import { SQLITE_MIGRATIONS } from "@earendil-works/pi-durable/storage/sqlite"

import {
  bindWorkerCtx,
  runInRequestScope,
} from "../../../runtime/request-scope"
import { readDurableNamespace } from "../durable-namespace"
import { HostedSandboxNotReadyError } from "../durable-sandbox"
import { migratePiStorage } from "../migrate-pi-storage"
import { UserPiDurable as HostedUserPiDurable } from "../user-pi-durable"

import {
  createHostedTrace,
  createScriptedSandboxPort,
  hostedModels,
} from "./hosted-fixtures"

import type { PlanModeState } from "../../plan-state"
import type { HostedSandboxPort } from "../hosted-sandbox-env"
import type { Models } from "@earendil-works/pi-ai"
import type { ChatModelSelection } from "@workspace/pi-protocol/chat-protocol"

export class UserPiDurable extends HostedUserPiDurable {
  #port: HostedSandboxPort | undefined
  #sandboxNotReady = false

  protected override async loadProjectSettings() {
    if (await this.ctx.storage.get("fixture:settings-unavailable")) {
      throw new Error("Fixture settings are unavailable")
    }
    return null
  }

  disableFixtureSettings() {
    return this.ctx.storage.put("fixture:settings-unavailable", true)
  }

  protected override resolveModel(selection: ChatModelSelection | undefined) {
    return Promise.resolve({
      ref: {
        provider: "hosted",
        modelId: typeof selection === "object" ? selection.id : "hosted",
      },
      models: hostedModels as unknown as Models,
    })
  }

  protected override resolveSandbox() {
    if (this.#sandboxNotReady) {
      throw new HostedSandboxNotReadyError()
    }
    return Promise.resolve(this.#port)
  }

  protected override resolveStartedSandbox() {
    if (this.#sandboxNotReady) {
      return Promise.resolve(undefined)
    }
    return Promise.resolve(this.#port)
  }

  reportSandboxNotReady() {
    this.#sandboxNotReady = true
  }

  #resumeCopy?: () => void

  copyPending() {
    return Boolean(this.#resumeCopy)
  }

  resumeCopy() {
    this.#resumeCopy?.()
    this.#resumeCopy = undefined
  }

  enableFixtureVolume() {
    const port = createScriptedSandboxPort(createHostedTrace())
    let first = true
    this.#port = {
      ...port,
      write: async (path, content) => {
        if (first) {
          first = false
          throw new Error("offline")
        }
        await new Promise<void>((resolve) => {
          this.#resumeCopy = resolve
        })
        await port.write(path, content)
      },
    }
  }

  readFixtureVolume(path: string) {
    return this.#port?.read(path)
  }

  async seedPi12() {
    const { sql } = this.ctx.storage
    this.ctx.storage.transactionSync(() => {
      sql.exec(
        "CREATE TABLE durable_schema (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), version INTEGER NOT NULL) STRICT"
      )
      sql.exec("INSERT INTO durable_schema VALUES (1, 1)")
      for (const statement of SQLITE_MIGRATIONS[0].statements)
        sql.exec(statement)
      sql.exec("UPDATE durable_metadata SET next_id = '5', next_seq = 2")
      sql.exec(
        "INSERT INTO record_ids VALUES (2, 'conversation'), (3, 'entry'), (4, 'conversation')"
      )
      sql.exec(
        "INSERT INTO conversations VALUES (2, NULL, NULL, ?), (4, NULL, NULL, ?)",
        JSON.stringify({ id: 2 }),
        JSON.stringify({ id: 4 })
      )
      sql.exec(
        "INSERT INTO entries VALUES (3, 2, NULL, 1, ?)",
        JSON.stringify({
          id: 3,
          conversationId: 2,
          kind: "pi.user",
          model: [{ role: "user", content: "From Pi 1.2", timestamp: 1000 }],
        })
      )
      sql.exec("CREATE TABLE fleet_fixture_workspace (content TEXT)")
      sql.exec("INSERT INTO fleet_fixture_workspace VALUES ('original')")
    })
    await this.ctx.storage.put("fleet-pi:deleted-conversations", ["4"])
  }

  async schemaState() {
    await migratePiStorage(this.ctx)
    const { sql } = this.ctx.storage
    return {
      versions: sql.exec("SELECT version FROM pi_durable_schema").toArray(),
      workspace: sql
        .exec("SELECT content FROM fleet_fixture_workspace")
        .toArray(),
      prefixedIndexes: sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'pi_%'"
        )
        .toArray().length,
      legacyTables: sql
        .exec("SELECT name FROM sqlite_master WHERE name = 'durable_schema'")
        .toArray(),
    }
  }

  hasSleepingPoll() {
    return (
      this.ctx.storage.sql
        .exec("SELECT id FROM pi_tasks WHERE status = 'sleeping'")
        .toArray().length > 0
    )
  }

  hasAnswered() {
    return (
      this.ctx.storage.sql
        .exec("SELECT id FROM pi_submissions WHERE status = 'done'")
        .toArray().length > 0
    )
  }

  replayPlanChange(
    conversationId: string,
    state: PlanModeState,
    assistantId: string,
    expectedVersion?: number
  ) {
    return this.persistPlanChange(
      "fleet-pi:plan-state:" + conversationId,
      state,
      assistantId,
      expectedVersion
    )
  }

  storedPlanAssistantId(conversationId: string) {
    return this.ctx.storage
      .get<{ assistantId?: string }>("fleet-pi:plan-state:" + conversationId)
      .then((stored) => stored?.assistantId)
  }

  storedPlanVersion(conversationId: string) {
    return this.ctx.storage
      .get<{ version?: number }>("fleet-pi:plan-state:" + conversationId)
      .then((stored) => (stored === undefined ? -1 : (stored.version ?? 0)))
  }

  sessionSummaryRows() {
    const tables = this.ctx.storage.sql
      .exec(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'fleet_session_summaries'"
      )
      .toArray()
    if (tables.length === 0) return []
    return this.ctx.storage.sql
      .exec(
        "SELECT conversation_id, first_message, message_count, last_entry_id, dirty FROM fleet_session_summaries ORDER BY conversation_id"
      )
      .toArray()
  }

  triggerAlarm() {
    return this.alarm()
  }
}

export default {
  fetch(request: Request, _env: unknown, ctx: unknown): Promise<Response> {
    return runInRequestScope(async () => {
      // Intentionally omit bindWorkerEnv so resolution must succeed purely via
      // workerd's callable `ctx.exports.UserPiDurable` loopback namespace.
      bindWorkerCtx(ctx)
      const namespace = readDurableNamespace()
      if (!namespace) {
        return Response.json(
          { message: "Hosted agent runtime is unavailable." },
          { status: 503 }
        )
      }
      const url = new URL(request.url)
      const user = url.searchParams.get("user") ?? "ctx-exports-probe"
      const stub = namespace.getByName(user)
      const created = await stub.fetch(
        new Request("https://user-pi-durable/sessions", { method: "POST" })
      )
      return Response.json({
        namespaceType: typeof namespace,
        status: created.status,
        body: await created.json(),
      })
    })
  },
}
