import { classifyToolPath } from "./mutation-tier"

export type CommandPolicyResult = {
  allowed: boolean
  reason?: string
}

const PROTECTED_WORKSPACE_MENTION =
  /agent-workspace\/(?:system|evals)\b|(?:^|[\s;&|()])(?:system|evals)\b|\/(?:system|evals)\//

const BASH_PROTECTED_MUTATION_HINT =
  /\b(rm|rmdir|mv|cp|install|sed|tee|chmod|truncate|python|node|perl|ruby|php|awk|git|xargs|env|sort|uniq)\b/i

const BLOCKED_SYNTAX_PATTERNS = [
  /\$\(/,
  /`/,
  /(^|[^<])>(?!>)/,
  />>/,
  /<\(/,
  />\(/,
  /\b(?:bash|sh|zsh|fish)\s+-c\b/i,
  /\b(?:node|python|python3|perl|ruby)\s+-[ce]\b/i,
]

const BLOCKED_COMMAND_SEPARATORS = /([;&]|\|\|)/

const MUTATING_COMMANDS = new Set([
  "rm",
  "rmdir",
  "mv",
  "cp",
  "mkdir",
  "touch",
  "chmod",
  "chown",
  "chgrp",
  "ln",
  "tee",
  "truncate",
  "dd",
  "shred",
  "install",
  "sudo",
  "su",
  "kill",
  "pkill",
  "killall",
  "reboot",
  "shutdown",
  "systemctl",
  "service",
  "vim",
  "vi",
  "nano",
  "emacs",
  "code",
  "subl",
])

const NETWORK_COMMANDS = new Set([
  "curl",
  "wget",
  "nc",
  "ncat",
  "telnet",
  "ssh",
  "scp",
  "sftp",
  "rsync",
])

const READ_ONLY_COMMANDS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "grep",
  "find",
  "ls",
  "pwd",
  "echo",
  "printf",
  "wc",
  "sort",
  "uniq",
  "diff",
  "file",
  "stat",
  "du",
  "df",
  "tree",
  "which",
  "whereis",
  "type",
  "env",
  "printenv",
  "uname",
  "whoami",
  "id",
  "date",
  "cal",
  "uptime",
  "ps",
  "top",
  "htop",
  "free",
  "jq",
  "sed",
  "rg",
  "fd",
  "bat",
  "eza",
])

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "remote",
  "ls-files",
  "ls-tree",
])

const PACKAGE_MANAGER_READ_ONLY_SUBCOMMANDS = new Set(["list", "ls", "why"])

const MUTATING_FIND_ACTIONS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprintf",
  "-fls",
  "-fprint0",
])

function hasMutatingFindAction(args: Array<string>): boolean {
  return args.some((arg) => MUTATING_FIND_ACTIONS.has(arg))
}

function hasShortFlagLetter(arg: string, pattern: RegExp): boolean {
  return !arg.startsWith("--") && pattern.test(arg)
}

function hasDisallowedFlags(
  args: Array<string>,
  options: {
    exact?: ReadonlyArray<string>
    prefixes?: ReadonlyArray<string>
    shortPattern?: RegExp
  }
): boolean {
  for (const arg of args) {
    if (arg === "--") break
    if (options.exact?.includes(arg)) return true
    if (options.prefixes?.some((prefix) => arg.startsWith(prefix))) return true
    if (options.shortPattern && hasShortFlagLetter(arg, options.shortPattern)) {
      return true
    }
  }
  return false
}

function evaluateSedCommand(args: Array<string>): CommandPolicyResult {
  let hasPrintOnly = false
  let afterDoubleDash = false
  let expectingExpression = false
  let sawExplicitExpression = false
  const expressions: Array<string> = []
  let positionalIndex = 0

  for (const arg of args) {
    if (expectingExpression) {
      expressions.push(arg)
      expectingExpression = false
      continue
    }
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      if (arg === "-n" || arg === "--quiet" || arg === "--silent") {
        hasPrintOnly = true
        continue
      }
      if (arg === "-e" || arg === "--expression") {
        sawExplicitExpression = true
        expectingExpression = true
        continue
      }
      if (arg.startsWith("--expression=")) {
        sawExplicitExpression = true
        expressions.push(arg.slice("--expression=".length))
        continue
      }
      return deny("sed is only allowed in non-mutating line-range print mode.")
    }
    if (!sawExplicitExpression && positionalIndex === 0) {
      expressions.push(arg)
    }
    positionalIndex += 1
  }

  if (
    !hasPrintOnly ||
    expectingExpression ||
    expressions.length === 0 ||
    !expressions.every((expr) => /^\d+(?:,(?:\d+|\$))?p$/.test(expr))
  ) {
    return deny("sed is only allowed in non-mutating line-range print mode.")
  }

  return { allowed: true }
}

function extractSortOutputTargets(args: Array<string>): Array<string> {
  const targets: Array<string> = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ""
    if (arg === "--") break
    if (arg === "-o" || arg === "--output") {
      const next = args[index + 1]
      if (next) targets.push(next)
      index += 1
      continue
    }
    if (arg.startsWith("--output=") && arg.length > "--output=".length) {
      targets.push(arg.slice("--output=".length))
      continue
    }
    if (!arg.startsWith("--")) {
      const match = /^-[a-zA-Z]*o(.*)$/.exec(arg)
      if (match) {
        if (match[1]) {
          targets.push(match[1])
        } else {
          const next = args[index + 1]
          if (next) targets.push(next)
          index += 1
        }
      }
    }
  }
  return targets
}

function extractSedWriteTargets(args: Array<string>): Array<string> {
  const targets: Array<string> = []
  const writePattern = /(?:^|[;\s])\d*(?:,(?:\d+|\$))?w\s+(\S+)/g
  for (const arg of args) {
    if (arg.startsWith("-")) continue
    targets.push(arg)
    for (const match of arg.matchAll(writePattern)) {
      if (match[1]) targets.push(match[1])
    }
  }
  return targets
}

const UNIQ_VALUE_FLAGS = new Set([
  "-f",
  "-s",
  "-w",
  "--skip-fields",
  "--skip-chars",
  "--check-chars",
])

function evaluateSortCommand(args: Array<string>): CommandPolicyResult {
  if (
    hasDisallowedFlags(args, {
      exact: ["-o", "--output", "--compress-program"],
      prefixes: ["--output=", "--compress-program="],
      shortPattern: /^-[a-zA-Z]*o/,
    })
  ) {
    return deny("sort output or compression flags are not allowed.")
  }
  return { allowed: true }
}

function evaluateUniqCommand(args: Array<string>): CommandPolicyResult {
  let afterDoubleDash = false
  let skipNext = false
  let positionals = 0
  for (const arg of args) {
    if (skipNext) {
      skipNext = false
      continue
    }
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash && UNIQ_VALUE_FLAGS.has(arg)) {
      skipNext = true
      continue
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      continue
    }
    positionals += 1
    if (positionals > 1) {
      return deny("uniq output file arguments are not allowed in Plan mode.")
    }
  }
  return { allowed: true }
}

function hasUnclosedQuotesOrTrailingEscape(command: string): boolean {
  let quote: '"' | "'" | undefined
  let escaped = false
  for (const char of command) {
    if (escaped) {
      escaped = false
      continue
    }
    if (char === "\\" && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
    }
  }
  return Boolean(quote) || escaped
}

/**
 * Path arguments of mutating commands, plus redirection targets.
 * Agent mode uses this to keep `system/` and `evals/` off raw bash.
 */
export function listMutatingCommandTargets(command: string): Array<string> {
  if (!command || typeof command !== "string") return []

  const targets: Array<string> = []
  for (const clause of splitShellClauses(command)) {
    const tokens = tokenizeShellLike(clause)
    let commandName: string | undefined
    let commandTokenIndex = -1
    let seenEnvWrapper = false
    let expectingRedirect = false
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index] ?? ""
      if (!commandName && isEnvAssignment(token)) continue
      const redirectTarget = redirectionTarget(token)
      if (redirectTarget === "pending") {
        expectingRedirect = true
        continue
      }
      if (redirectTarget) {
        targets.push(redirectTarget)
        continue
      }
      if (expectingRedirect) {
        targets.push(token)
        expectingRedirect = false
        continue
      }
      if (!commandName) {
        if (seenEnvWrapper && token.startsWith("-")) continue
        const normalized = normalizeCommandName(token)
        if (normalized === "env") {
          seenEnvWrapper = true
          continue
        }
        commandName = normalized
        commandTokenIndex = index
        continue
      }
      if (MUTATING_COMMANDS.has(commandName) && !token.startsWith("-")) {
        targets.push(token)
      }
    }
    const commandTokens =
      commandTokenIndex >= 0 ? tokens.slice(commandTokenIndex) : tokens
    targets.push(...inPlaceEditTargets(commandName, commandTokens))
  }
  return targets
}

/**
 * Catches bash shapes that mention `system/` or `evals/` but evade token
 * extraction (interpreters, wrappers, or `cd` + relative targets).
 */
export function bashEvasionTargetsProtectedWorkspace(command: string): boolean {
  const normalized = command.replace(/\\/g, "/")
  if (!PROTECTED_WORKSPACE_MENTION.test(normalized)) return false

  for (const target of listMutatingCommandTargets(command)) {
    const classified = classifyToolPath(target)
    if (classified.scoped && classified.tier === "protected") {
      return false
    }
  }

  return BASH_PROTECTED_MUTATION_HINT.test(normalized)
}

/**
 * `sed` without `-n` (or with `-i`) and `find` mutating actions edit files,
 * even though Plan mode allows their read-only forms.
 */
function inPlaceEditTargets(
  commandName: string | undefined,
  tokens: Array<string>
): Array<string> {
  if (!commandName) return []
  const args = tokens.slice(1).filter((token) => !isEnvAssignment(token))
  if (commandName === "sort") {
    return extractSortOutputTargets(args)
  }
  if (commandName === "sed" && !evaluateSedCommand(args).allowed) {
    return extractSedWriteTargets(args)
  }
  if (commandName === "find" && hasMutatingFindAction(args)) {
    return args.filter((arg) => !arg.startsWith("-"))
  }
  return []
}

function redirectionTarget(token: string): string | undefined {
  if (token === ">" || token === ">>") return "pending"
  if (token.startsWith(">>") && token.length > 2) return token.slice(2)
  if (token.startsWith(">") && token.length > 1) return token.slice(1)
  return undefined
}

function splitShellClauses(command: string): Array<string> {
  const clauses: Array<string> = []
  let current = ""
  let quote: '"' | "'" | undefined

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? ""
    if (quote) {
      current += char
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    const isDouble =
      (char === "&" && command[index + 1] === "&") ||
      (char === "|" && command[index + 1] === "|")
    const isNewline = char === "\n" || char === "\r"
    if (char === ";" || char === "|" || char === "&" || isDouble || isNewline) {
      if (isDouble) index += 1
      const trimmed = current.trim()
      if (trimmed) clauses.push(trimmed)
      current = ""
      continue
    }
    current += char
  }

  const trimmed = current.trim()
  if (trimmed) clauses.push(trimmed)
  return clauses
}

export function evaluatePlanCommand(command: string): CommandPolicyResult {
  // Input validation: reject null/undefined and non-string inputs
  if (!command || typeof command !== "string") {
    return deny("Invalid command input.")
  }

  const trimmed = command.trim()
  if (!trimmed) return deny("Command is empty.")

  // Plan mode must never accept shell command termination or other controls.
  const hasControlChars = Array.from(trimmed).some((char) => {
    const code = char.charCodeAt(0)
    // Allow tab for ordinary argument separation. Newline and carriage return
    // are command separators and therefore must be rejected.
    return (
      (code >= 0 && code <= 8) ||
      code === 10 ||
      code === 11 ||
      code === 12 ||
      code === 13 ||
      (code >= 14 && code <= 31) ||
      code === 127
    )
  })
  if (hasControlChars) {
    return deny("Command contains invalid control characters.")
  }

  // Reject excessively long commands to prevent DoS
  if (trimmed.length > 10000) {
    return deny("Command is too long.")
  }

  if (BLOCKED_COMMAND_SEPARATORS.test(trimmed)) {
    return deny("Command separators are not allowed in Plan mode.")
  }

  if (BLOCKED_SYNTAX_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return deny(
      "Shell execution, substitution, and redirection are not allowed."
    )
  }

  if (hasUnclosedQuotesOrTrailingEscape(trimmed)) {
    return deny("Command has an unclosed quote or escape.")
  }

  const segments = parsePipelineSegments(trimmed)
  for (const segment of segments) {
    const result = evaluatePipelineSegment(segment)
    if (!result.allowed) return result
  }

  return { allowed: true }
}

function evaluatePipelineSegment(segment: string): CommandPolicyResult {
  const tokens = tokenizeShellLike(segment)
  const commandIndex = tokens.findIndex((token) => !isEnvAssignment(token))
  if (commandIndex > 0) {
    return deny(
      "Environment variable assignments are not allowed in Plan mode."
    )
  }
  const command = tokens[commandIndex]
  if (!command) return deny("Pipeline segment is empty.")

  const commandName = normalizeCommandName(command)
  const args = tokens.slice(commandIndex + 1)

  if (MUTATING_COMMANDS.has(commandName)) {
    return deny(`${commandName} can mutate files, processes, or system state.`)
  }

  if (NETWORK_COMMANDS.has(commandName)) {
    return deny("Network commands are not allowed in Plan mode.")
  }

  if (commandName === "env" && args.length > 0) {
    return deny("env command execution is not allowed in Plan mode.")
  }
  if (commandName === "git") return evaluateGitCommand(args)
  if (
    commandName === "npm" ||
    commandName === "pnpm" ||
    commandName === "yarn"
  ) {
    return evaluatePackageManagerCommand(commandName, args)
  }
  if (
    commandName === "node" ||
    commandName === "python" ||
    commandName === "python3"
  ) {
    return args.length === 1 && args[0] === "--version"
      ? { allowed: true }
      : deny(`${commandName} is only allowed for version checks.`)
  }
  if (commandName === "find" && hasMutatingFindAction(args)) {
    return deny(
      "find actions that execute commands or delete files are not allowed."
    )
  }
  if (commandName === "awk") {
    return deny("awk is not allowed in Plan mode.")
  }
  if (commandName === "sed") return evaluateSedCommand(args)
  if (commandName === "sort") return evaluateSortCommand(args)
  if (commandName === "uniq") return evaluateUniqCommand(args)
  if (
    commandName === "fd" &&
    hasDisallowedFlags(args, {
      exact: ["-x", "-X", "--exec", "--exec-batch"],
      prefixes: ["--exec=", "--exec-batch="],
      shortPattern: /^-[a-zA-Z]*[xX]/,
    })
  ) {
    return deny("fd execution flags are not allowed in Plan mode.")
  }
  if (
    commandName === "rg" &&
    hasDisallowedFlags(args, { exact: ["--pre"], prefixes: ["--pre="] })
  ) {
    return deny("rg preprocessor execution is not allowed in Plan mode.")
  }
  if (
    commandName === "tree" &&
    hasDisallowedFlags(args, {
      exact: ["-o", "--output"],
      prefixes: ["--output="],
      shortPattern: /^-[a-zA-Z]*o/,
    })
  ) {
    return deny("tree output flags are not allowed in Plan mode.")
  }
  if (
    commandName === "less" &&
    hasDisallowedFlags(args, {
      exact: ["-o", "-O", "--log-file", "--LOG-FILE"],
      prefixes: ["--log-file=", "--LOG-FILE="],
      shortPattern: /^-[a-zA-Z]*[oO]/,
    })
  ) {
    return deny("less log output flags are not allowed in Plan mode.")
  }
  if (
    commandName === "bat" &&
    hasDisallowedFlags(args, { exact: ["--pager"], prefixes: ["--pager="] })
  ) {
    return deny("bat pager override is not allowed in Plan mode.")
  }
  if (
    commandName === "date" &&
    hasDisallowedFlags(args, {
      exact: ["-s", "--set"],
      prefixes: ["--set="],
      shortPattern: /^-[a-zA-Z]*s/,
    })
  ) {
    return deny("date set flags are not allowed in Plan mode.")
  }

  return READ_ONLY_COMMANDS.has(commandName)
    ? { allowed: true }
    : deny(`${commandName} is not allowed in Plan mode.`)
}

const MUTATING_GIT_BRANCH_FLAGS = new Set([
  "-d",
  "-D",
  "--delete",
  "-m",
  "-M",
  "--move",
  "-c",
  "-C",
  "--copy",
  "-f",
  "--force",
  "-u",
  "--set-upstream-to",
  "--unset-upstream",
  "--edit-description",
  "--track",
  "--no-track",
])

const GIT_BRANCH_LIST_MODE_FLAGS = new Set([
  "--list",
  "-l",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
])

function evaluateGitCommand(args: Array<string>): CommandPolicyResult {
  const subcommand = args[0]
  if (!subcommand) return deny("git requires a read-only subcommand.")
  if (
    args.some(
      (arg) =>
        arg === "--output" ||
        arg.startsWith("--output=") ||
        arg === "--ext-diff"
    )
  ) {
    return deny(
      "git output redirection or external diff execution is not allowed in Plan mode."
    )
  }
  if (subcommand === "config") {
    if (args[1] === "--get" && args.length <= 3) return { allowed: true }
    if ((args[1] === "--list" || args[1] === "-l") && args.length === 2) {
      return { allowed: true }
    }
    return deny("git config is only allowed with --get or --list in Plan mode.")
  }
  if (!GIT_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
    return deny(`git ${subcommand} is not allowed in Plan mode.`)
  }
  const subArgs = args.slice(1)
  if (subcommand === "branch") {
    if (
      subArgs.some(
        (arg) =>
          MUTATING_GIT_BRANCH_FLAGS.has(arg) ||
          arg.startsWith("--set-upstream-to=")
      )
    ) {
      return deny("git branch mutation flags are not allowed in Plan mode.")
    }
    const hasListModeFlag = subArgs.some((arg) =>
      GIT_BRANCH_LIST_MODE_FLAGS.has(arg)
    )
    const hasPositionalArg = subArgs.some((arg) => !arg.startsWith("-"))
    if (hasPositionalArg && !hasListModeFlag) {
      return deny("git branch creation is not allowed in Plan mode.")
    }
    return { allowed: true }
  }
  if (subcommand === "remote") {
    if (
      subArgs.length === 0 ||
      (subArgs.length === 1 &&
        (subArgs[0] === "-v" || subArgs[0] === "--verbose")) ||
      subArgs[0] === "get-url" ||
      (subArgs[0] === "show" && subArgs.includes("-n"))
    ) {
      return { allowed: true }
    }
    return deny("git remote mutations are not allowed in Plan mode.")
  }
  return { allowed: true }
}

function evaluatePackageManagerCommand(
  commandName: string,
  args: Array<string>
): CommandPolicyResult {
  const subcommand = args[0]
  if (!subcommand)
    return deny(`${commandName} requires a read-only subcommand.`)
  return PACKAGE_MANAGER_READ_ONLY_SUBCOMMANDS.has(subcommand)
    ? { allowed: true }
    : deny(`${commandName} ${subcommand} is not allowed in Plan mode.`)
}

function tokenizeShellLike(command: string) {
  const tokens: Array<string> = []
  let current = ""
  let quote: '"' | "'" | undefined

  for (const char of command) {
    if (quote) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }

    if (char === '"' || char === "'") {
      quote = char
      continue
    }

    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current)
        current = ""
      }
      continue
    }

    current += char
  }

  if (current) tokens.push(current)
  return tokens
}

function normalizeCommandName(command: string) {
  return command.split("/").pop()?.toLowerCase() ?? command.toLowerCase()
}

function isEnvAssignment(token: string) {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)
}

function parsePipelineSegments(command: string): Array<string> {
  const segments: Array<string> = []
  let current = ""
  let quote: '"' | "'" | undefined
  let escaped = false

  for (const char of command) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }

    if (char === "\\") {
      escaped = true
      continue
    }

    if (quote) {
      if (char === quote) {
        quote = undefined
      } else {
        current += char
      }
      continue
    }

    if (char === '"' || char === "'") {
      quote = char
      continue
    }

    if (char === "|") {
      segments.push(current.trim())
      current = ""
      continue
    }

    current += char
  }

  if (current) {
    segments.push(current.trim())
  }

  return segments.filter((segment) => segment.length > 0)
}

function deny(reason: string): CommandPolicyResult {
  return { allowed: false, reason }
}

/**
 * Agent-mode tiers for the hosted Durable Object runtime. Protected paths stay blocked.
 * Rationale-required paths require a non-empty rationale.
 */
export function agentWorkspaceMutationBlock(
  path: string,
  rationale?: string
): string | undefined {
  const classified = classifyToolPath(path)
  if (!classified.scoped) return undefined
  switch (classified.tier) {
    case "free":
      return undefined
    case "protected":
      return `protected ${classified.relativePath}`
    case "rationale-required":
      if (rationale?.trim()) return undefined
      return `${classified.relativePath} without a rationale`
    default: {
      const exhaustive: never = classified.tier
      return exhaustive
    }
  }
}

export function agentWorkspaceBashBlock(command: string): string | undefined {
  if (bashEvasionTargetsProtectedWorkspace(command)) {
    return "protected system/** or evals/**"
  }
  for (const target of listMutatingCommandTargets(command)) {
    const block = agentWorkspaceMutationBlock(target)
    if (block) return block
  }
  return undefined
}
