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
  for (const file of files) {
    if (file.isDirectory || !file.name.endsWith(".md")) continue
    const name = commandName(file.name)
    if (!name || commands.has(name)) continue
    const text = await reader.read(`${PROMPTS_DIR}/${file.name}`)
    const description = text ? parseFrontmatter(text).description : undefined
    commands.set(name, {
      name,
      description,
      source: "prompt",
      passThrough: true,
    })
  }
  return {
    commands: [...commands.values()].sort((left, right) =>
      left.name.localeCompare(right.name)
    ),
    diagnostics: [],
  }
}
