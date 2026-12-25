import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import cloudflareConfig from "../../../../../cloudflare.config"
import {
  bindWorkerCtx,
  bindWorkerEnv,
  runInRequestScope,
} from "../../../runtime/request-scope"
import { readDurableNamespace } from "../durable-namespace"

const webRoot = join(import.meta.dirname, "../../../../../")
const webSrc = join(webRoot, "src")

function productionSources(dir: string, files: Array<string> = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "__tests__" || entry.endsWith(".test.ts")) continue
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) {
      productionSources(path, files)
      continue
    }
    if (path.endsWith(".ts") || path.endsWith(".tsx")) files.push(path)
  }
  return files
}

describe("UserPiDurable binding", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it("exports one sqlite class in cloudflare.config.ts without a self-binding", () => {
    const prod = cloudflareConfig({ isPreview: false, mode: "production" })
    expect(prod.worker.exports.UserPiDurable).toEqual({
      type: "durable-object",
      storage: "sqlite",
    })
    expect("USER_PI_DURABLE" in prod.worker.env).toBe(false)
    expect(prod.worker.env.CODEMODE_SANDBOX).toEqual({
      type: "durable-object",
      worker: "fleet-pi-codemode",
      exportName: "CodemodeSandbox",
    })

    const preview = cloudflareConfig({ isPreview: true, mode: "production" })
    expect(preview.worker.exports.UserPiDurable).toEqual({
      type: "durable-object",
      storage: "sqlite",
    })
    expect("USER_PI_DURABLE" in preview.worker.env).toBe(false)
    expect(preview.worker.env).toMatchObject({
      FLEET_PI_DEPLOYMENT_TRUST_ZONE: {
        type: "text",
        value: "preview",
      },
      CODEMODE_SANDBOX: {
        type: "durable-object",
        worker: "fleet-pi-codemode-preview",
        exportName: "CodemodeSandbox",
      },
    })

    vi.stubEnv("FLEET_PI_CODEMODE_PREVIEW_WORKER", "fleet-pi-codemode-pr-287")
    const prPreview = cloudflareConfig({ isPreview: true, mode: "production" })
    expect(prPreview.worker.env.CODEMODE_SANDBOX).toEqual({
      type: "durable-object",
      worker: "fleet-pi-codemode-pr-287",
      exportName: "CodemodeSandbox",
    })
  })

  it("prefers ctx.exports.UserPiDurable (including callable workerd namespaces) over env.USER_PI_DURABLE", () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    // In Cloudflare workerd, `ctx.exports.<DurableObject>` is callable (`typeof === "function"`).
    const exportedNamespace = Object.assign(function UserPiDurable() {}, {
      getByName: () => ({ fetch: async () => new Response("exported") }),
    })
    const envNamespace = {
      getByName: () => ({ fetch: async () => new Response("env") }),
    }

    expect(typeof exportedNamespace).toBe("function")

    runInRequestScope(() => {
      bindWorkerEnv({ USER_PI_DURABLE: envNamespace })
      bindWorkerCtx({ exports: { UserPiDurable: exportedNamespace } })
      expect(readDurableNamespace()).toBe(exportedNamespace)
    })

    runInRequestScope(() => {
      bindWorkerEnv({ USER_PI_DURABLE: envNamespace })
      bindWorkerCtx({ exports: { UserPiDurable: { getByName: "not-a-fn" } } })
      expect(readDurableNamespace()).toBe(envNamespace)
    })

    runInRequestScope(() => {
      bindWorkerEnv({ USER_PI_DURABLE: envNamespace })
      bindWorkerCtx({ exports: {} })
      expect(readDurableNamespace()).toBe(envNamespace)
    })
  })

  it("opens Pi Durable storage only inside the Durable Object", () => {
    const importers = productionSources(webSrc).filter(
      (path) =>
        readFileSync(path, "utf8").includes('from "agents/harness/pi"') &&
        readFileSync(path, "utf8").includes("new PiHarness")
    )
    expect(importers.map((path) => relative(webSrc, path))).toEqual([
      "lib/pi/durable/user-pi-durable.ts",
    ])
  })

  it("does not construct an AgentSession", () => {
    const owner = readFileSync(
      join(webSrc, "lib/pi/durable/user-pi-durable.ts"),
      "utf8"
    )
    const server = readFileSync(join(webSrc, "worker.ts"), "utf8")
    for (const source of [owner, server]) {
      expect(source).not.toContain("AgentSession")
      expect(source).not.toContain("createAgentSessionServices")
    }
    expect(server).toContain(
      'export { UserPiDurable } from "./lib/pi/durable/user-pi-durable"'
    )
    expect(server).not.toContain("USER_PI_DURABLE")
  })

  it("keeps local coding-agent sessions and routes hosted Agent turns to the Durable Object", () => {
    const chat = readFileSync(join(webSrc, "routes/api/chat.ts"), "utf8")
    const sessionFactory = readFileSync(
      join(webSrc, "lib/pi/runtime/session-factory.ts"),
      "utf8"
    )
    const postChat = readFileSync(
      join(webSrc, "lib/pi/chat-runtime/handlers/post-chat.ts"),
      "utf8"
    )
    const hosted = readFileSync(
      join(webSrc, "lib/pi/durable/hosted-agent-turn.ts"),
      "utf8"
    )
    expect(chat).not.toContain("UserPiDurable")
    expect(chat).toContain("postChatHandler")
    expect(sessionFactory).toContain("createAgentSessionServices")
    expect(sessionFactory).not.toContain("Harness.open")
    expect(postChat).toContain("isLegacyChatSession")
    expect(postChat).toContain("streamHostedAgentTurn")
    expect(hosted).not.toContain("createAgentSessionServices")
    expect(hosted).not.toContain("SessionManager")
  })
})
