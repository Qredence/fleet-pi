import { RequestContextError } from "../../app-runtime"
import { decryptString, encryptString } from "../../auth/crypto"
import { requireEncryptionSecret } from "../../db/chat-postgres-guards"

import { assertSafeCustomProviderBaseUrl } from "./openai-chat-completions-url"

import type { ChatMcpProtocol } from "@workspace/pi-protocol/chat-protocol"

/** Stored MCP server. Ciphertext stays here and off the public settings schema. */
export type McpServerSetting = {
  name: string
  url: string
  protocol?: ChatMcpProtocol
  headers?: Record<string, string>
  encryptedHeaders?: string
}

function readHeaders(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  )
}

export function readMcpServers(
  value: unknown
): Array<McpServerSetting> | undefined {
  if (!Array.isArray(value)) return undefined
  return value.flatMap((item) => {
    if (!item || typeof item.name !== "string" || typeof item.url !== "string")
      return []
    return [
      {
        name: item.name,
        url: item.url,
        protocol:
          item.protocol === "legacy" || item.protocol === "2026-07-28"
            ? item.protocol
            : undefined,
        headers: readHeaders(item.headers),
        encryptedHeaders:
          typeof item.encryptedHeaders === "string"
            ? item.encryptedHeaders
            : undefined,
      },
    ]
  })
}

export function hostedMcpUrl(server: McpServerSetting): URL {
  const url = new URL(server.url)
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hostname === "localhost" ||
    url.hostname.endsWith(".localhost")
  ) {
    throw new Error("Hosted MCP accepts public HTTPS endpoints.")
  }
  assertSafeCustomProviderBaseUrl(url.href)
  return url
}

export function hostedMcpHeaders(server: McpServerSetting) {
  if (!server.encryptedHeaders) return server.headers
  const decoded = decryptString(
    server.encryptedHeaders,
    requireEncryptionSecret()
  )
  const headers = decoded && readHeaders(JSON.parse(decoded))
  if (!headers) throw new Error("MCP credentials could not be opened.")
  return headers
}

function encryptedHeaderValue(
  headers: Record<string, string> | undefined
): string | undefined {
  if (!headers || Object.keys(headers).length === 0) return undefined
  return encryptString(JSON.stringify(headers), requireEncryptionSecret())
}

export function protectHostedMcpServers(
  servers: ReadonlyArray<McpServerSetting>,
  previous: ReadonlyArray<McpServerSetting>
) {
  return servers.map((server) => {
    let url: URL
    try {
      url = hostedMcpUrl(server)
    } catch {
      throw new RequestContextError(
        "MCP server URLs must use public HTTPS.",
        400
      )
    }
    const saved = previous.find(
      (item) =>
        item.name === server.name && URL.parse(item.url)?.href === url.href
    )
    // An empty header box is the redacted form. Keep the stored ciphertext
    // until the server is removed or its URL changes.
    const replacement = encryptedHeaderValue(server.headers)
    const encryptedHeaders =
      replacement ??
      server.encryptedHeaders ??
      saved?.encryptedHeaders ??
      encryptedHeaderValue(saved?.headers)
    return {
      name: server.name,
      url: url.href,
      ...(server.protocol && { protocol: server.protocol }),
      ...(encryptedHeaders && { encryptedHeaders }),
    }
  })
}
