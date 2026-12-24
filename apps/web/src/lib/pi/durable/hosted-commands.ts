import { WEB_BUILTIN_SLASH_COMMANDS } from "../slash-commands"

import { parseFrontmatter } from "./hosted-workspace-context"

import type { HostedWorkspaceReader } from "./hosted-workspace-context"
import type { ChatCommandsResponse } from "@workspace/pi-protocol/chat-protocol"

const PROMPTS_DIR = "pi/prompts"

function commandName(fileName: string) {
  const stem = fileName.replace(/\.md$/i, "").trim().replace(/\s+/g, "-")
  return /^[\w.-]+$/.test(stem) ? stem : ""
}

/** Built-in slash commands plus Markdown prompts in the hosted workspace. */
export async function listHostedSlashCommands(
  reader: HostedWorkspaceReader
): Promise<ChatCommandsResponse> {
  const commands = new Map(
    WEB_BUILTIN_SLASH_COMMANDS.map((command) => [command.name, command])
  )
  const files = await reader.list(PROMPTS_DIR)
  const candidates: Array<{ fileName: string; name: string }> = []
  const seen = new Set(commands.keys())
  for (const file of files) {
    if (file.isDirectory || !file.name.endsWith(".md")) continue
    const name = commandName(file.name)
    if (!name || seen.has(name)) continue
    seen.add(name)
    candidates.push({ fileName: file.name, name })
  }
  const resolved = await Promise.all(
    candidates.map(async ({ fileName, name }) => {
      const text = await reader.read(`${PROMPTS_DIR}/${fileName}`)
      const description = text ? parseFrontmatter(text).description : undefined
      return {
        name,
        description,
        source: "prompt" as const,
        passThrough: true,
      }
    })
  )
  for (const command of resolved) {
    commands.set(command.name, command)
  }
  return {
    commands: [...commands.values()].sort((left, right) =>
      left.name.localeCompare(right.name)
    ),
    diagnostics: [],
  }
}
