import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import { afterEach, describe, expect, it, vi } from "vitest"

import { selectHostedExtensions } from "@workspace/pi-protocol/hosted-resources"

import {
  hostedMcpUrl,
  protectHostedMcpServers,
} from "../../runtime/mcp-settings"
import { discoverHostedMcpTools } from "../durable-mcp"

describe("hosted extensions, code mode, and MCP", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("turns on a bundled extension by name and leaves unknown files unavailable", () => {
    const selected = selectHostedExtensions([
      "hosted-sandbox",
      "extensions/hosted-sandbox.ts",
      "extensions/vendor/filechanges.ts",
    ])
    expect(selected.enabled).toEqual(["hosted-sandbox"])
    expect(selected.unavailable).toEqual(["extensions/vendor/filechanges.ts"])
  })

  it("refuses stdio, non-https, and private/metadata MCP servers", () => {
    expect(() =>
      hostedMcpUrl({ name: "local", url: "stdio://files" })
    ).toThrow()
    expect(() =>
      hostedMcpUrl({ name: "local", url: "http://example.com/mcp" })
    ).toThrow()
    expect(() =>
      hostedMcpUrl({
        name: "metadata",
        url: "https://169.254.169.254/latest/meta-data",
      })
    ).toThrow()
    expect(() =>
      hostedMcpUrl({
        name: "mapped-metadata",
        url: "https://[::ffff:169.254.169.254]/mcp",
      })
    ).toThrow()
    expect(() =>
      hostedMcpUrl({
        name: "private",
        url: "https://10.0.0.1/mcp",
      })
    ).toThrow()
    expect(() =>
      hostedMcpUrl({ name: "docs", url: "https://example.com/mcp" })
    ).not.toThrow()
  })

  it.each([
    { protocol: undefined, modern: false },
    { protocol: "legacy" as const, modern: false },
    { protocol: undefined, modern: true },
    { protocol: "2026-07-28" as const, modern: true },
  ])(
    "invokes authenticated MCP tools with protocol $protocol and stateless server $modern",
    async ({ protocol, modern }) => {
      vi.stubEnv("BETTER_AUTH_SECRET", "fixture-encryption-key-for-tests-only")
      const url = "https://example.com/mcp"
      const credentials = { Authorization: "Bearer fixture-token" }
      const saved = protectHostedMcpServers(
        [{ name: "docs", url, protocol, headers: credentials }],
        []
      )
      expect(saved[0].encryptedHeaders).toBeTruthy()
      expect(JSON.stringify(saved)).not.toContain("fixture-token")
      expect(
        protectHostedMcpServers([{ name: "docs", url, protocol }], saved)
      ).toEqual(saved)
      expect(
        protectHostedMcpServers(
          [{ name: "docs", url, protocol, headers: {} }],
          saved
        )
      ).toEqual(saved)
      expect(
        protectHostedMcpServers([{ name: "docs", url: url + "/new" }], saved)
      ).toEqual([{ name: "docs", url: url + "/new" }])
      expect(
        protectHostedMcpServers(
          [{ name: "docs", url: "https://example.com/" }],
          [{ name: "docs", url: "https://example.com", headers: credentials }]
        )[0].encryptedHeaders
      ).toBeTruthy()

      const messages: Array<{
        method: string
        args?: object
        authorization: string | null
        redirect: RequestRedirect
      }> = []
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init)
          if (request.method !== "POST")
            return new Response(null, { status: 405 })
          const rpc = (await request.json()) as {
            id?: number
            method: string
            params?: Record<string, unknown>
          }
          messages.push({
            method: rpc.method,
            args: rpc.params,
            authorization: request.headers.get("authorization"),
            redirect: request.redirect,
          })
          if (rpc.method === "server/discover") {
            if (modern) {
              return Response.json({
                jsonrpc: "2.0",
                id: rpc.id,
                result: {
                  supportedVersions: ["2026-07-28"],
                  capabilities: { tools: {} },
                },
              })
            }
            return Response.json({
              jsonrpc: "2.0",
              id: rpc.id,
              error: {
                code: -32601,
                message: "Method not found",
              },
            })
          }
          if (rpc.id === undefined) return new Response(null, { status: 202 })
          const result =
            rpc.method === "initialize"
              ? {
                  protocolVersion: rpc.params?.protocolVersion,
                  capabilities: { tools: {} },
                  serverInfo: { name: "test-docs", version: "1.0.0" },
                }
              : rpc.method === "tools/list"
                ? {
                    tools: [
                      {
                        name: "find",
                        inputSchema: {
                          type: "object",
                          properties: { query: { type: "string" } },
                        },
                      },
                    ],
                  }
                : {
                    content: [{ type: "text", text: "MCP query result" }],
                    structuredContent: { count: 12 },
                  }
          return Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            result: modern
              ? {
                  ...result,
                  resultType: "complete",
                  ttlMs: 0,
                  cacheScope: "private",
                }
              : result,
          })
        }
      )

      const { tools, diagnostics } = await discoverHostedMcpTools([
        ...saved,
        ...saved,
      ])
      expect(diagnostics).toEqual([])
      expect(tools).toHaveLength(1)
      expect(tools[0]).toMatchObject({
        name: expect.stringMatching(/^mcp_docs_find_/),
        namespace: {
          name: "docs",
          description: "Tools from the docs MCP server.",
        },
        replay: "unsafe",
      })
      const output = await tools[0].execute(
        { query: "Pi sessions" },
        {} as never,
        BACKGROUND_CONTEXT
      )
      expect(output).toMatchObject({
        output: [{ type: "text", text: 'MCP query result\n{"count":12}' }],
      })
      expect(
        messages.filter(({ method }) => method === "tools/list")
      ).toHaveLength(2)
      expect(messages.slice(-3).map((item) => item.method)).toEqual(
        modern
          ? ["tools/list", "server/discover", "tools/call"]
          : ["initialize", "notifications/initialized", "tools/call"]
      )
      expect(
        messages.every(
          (item) =>
            item.authorization === credentials.Authorization &&
            item.redirect === "manual"
        )
      ).toBe(true)
      expect(messages.at(-1)?.args).toMatchObject({
        name: "find",
        arguments: { query: "Pi sessions" },
      })
    }
  )

  it("refuses an MCP redirect before forwarding credentials", async () => {
    const fetch = vi.fn(async () =>
      Response.redirect("https://example.net/mcp", 307)
    )
    vi.stubGlobal("fetch", fetch)

    const result = await discoverHostedMcpTools([
      {
        name: "docs",
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer fixture-token" },
      },
    ])

    expect(result).toEqual({
      tools: [],
      diagnostics: ["MCP unavailable: docs"],
    })
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      new URL("https://example.com/mcp"),
      expect.objectContaining({ redirect: "manual" })
    )
  })

  it("sanitizes non-identifier MCP server names for codemode namespaces", async () => {
    vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? init.body : ""
      const rpc = JSON.parse(body) as {
        id?: number
        method: string
      }
      if (rpc.id === undefined) return new Response(null, { status: 202 })
      const result =
        rpc.method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "fixture", version: "1.0.0" },
            }
          : {
              tools: [
                {
                  name: "lookup",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            }
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result })
    })

    const { tools, diagnostics } = await discoverHostedMcpTools([
      {
        name: "My Docs\n- injected",
        url: "https://example.com/a",
      },
      {
        name: "My Docs\n- injected",
        url: "https://example.com/b",
      },
    ])

    expect(diagnostics).toEqual([])
    expect(tools).toHaveLength(2)
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(2)
    for (const tool of tools) {
      expect(tool.namespace).toEqual({
        name: "My_Docs_-_injected",
        description: "Tools from the My_Docs_-_injected MCP server.",
      })
    }
  })
})
