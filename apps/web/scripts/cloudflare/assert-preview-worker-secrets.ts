import { execFileSync } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { DEFAULT_APP_ROLE } from "../../src/lib/db/app-role"
import { pollPreviewBranchConnectionUri } from "../../src/lib/deployment/neon-preview-connection"
import {
  PreviewWorkerIsolationError,
  assertPreviewAuthBaseUrl,
  assertPreviewChatDatabaseUrl,
  assertPreviewSecretAllowlist,
  buildPreviewWorkerSecrets,
  findDisallowedPreviewSecretNames,
  parsePreviewDeployJson,
  parseWranglerJsonOutput,
  previewNeonBranchName,
  previewWorkerName,
  resolvePreviewNeonAuthUrls,
} from "../../src/lib/deployment/preview-worker-isolation"

import type { NeonAuthUrlBundle } from "../../src/lib/deployment/preview-worker-isolation"

const scriptDir = dirname(fileURLToPath(import.meta.url))
const webRoot = resolve(scriptDir, "../..")

type Command = "validate" | "upload" | "audit" | "origin" | "resolve"

function readEnv(name: string) {
  return process.env[name]?.trim() ?? ""
}

function parseArgv(): {
  command: Command
  prNumber: string
  deployJsonPath: string
} {
  const args = process.argv.slice(2)
  const command = args[0]
  if (
    command !== "validate" &&
    command !== "upload" &&
    command !== "audit" &&
    command !== "origin" &&
    command !== "resolve"
  ) {
    throw new PreviewWorkerIsolationError(
      "Usage: assert-preview-worker-secrets.ts <validate|upload|audit|origin|resolve> --pr <number> [--deploy-json <path>]"
    )
  }

  let prNumber = ""
  let deployJsonPath = ""
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === "--pr" && args[i + 1]) {
      prNumber = args[i + 1]
      i += 1
      continue
    }
    if (arg === "--deploy-json" && args[i + 1]) {
      deployJsonPath = args[i + 1]
      i += 1
    }
  }

  if (command !== "origin" && !prNumber) {
    throw new PreviewWorkerIsolationError("--pr <number> is required.")
  }

  return {
    command,
    prNumber,
    deployJsonPath: deployJsonPath ? resolve(deployJsonPath) : "",
  }
}

async function resolvePreviewChatDatabaseUrl(prNumber: string) {
  const fromEnv = readEnv("FLEET_PI_PREVIEW_CHAT_DATABASE_URL")
  if (fromEnv) return fromEnv

  const projectId = readEnv("NEON_PROJECT_ID")
  const apiKey = readEnv("NEON_API_KEY")
  if (!projectId || !apiKey) {
    return ""
  }

  const branchName = previewNeonBranchName(prNumber)
  const roleName = readEnv("FLEET_PI_APP_ROLE") || DEFAULT_APP_ROLE
  const databaseName = readEnv("NEON_DATABASE_NAME") || "neondb"

  return (
    (await pollPreviewBranchConnectionUri({
      projectId,
      apiKey,
      branchName,
      roleName,
      databaseName,
      pooled: true,
      maxAttempts: Number(readEnv("NEON_PREVIEW_URI_MAX_ATTEMPTS") || "30"),
      delayMs: Number(readEnv("NEON_PREVIEW_URI_DELAY_MS") || "10000"),
    })) ?? ""
  )
}

function resolvePreviewAuthUrls(
  previewChatDatabaseUrl: string
): NeonAuthUrlBundle {
  return resolvePreviewNeonAuthUrls({
    previewChatDatabaseUrl,
    envBaseUrl: readEnv("PREVIEW_NEON_AUTH_BASE_URL"),
    envJwksUrl: readEnv("PREVIEW_NEON_AUTH_JWKS_URL"),
    envIssuer: readEnv("PREVIEW_NEON_AUTH_ISSUER"),
    useOverrides: readEnv("PREVIEW_NEON_AUTH_USE_OVERRIDES") === "1",
  })
}

function writeGithubOutput(values: Record<string, string>) {
  const githubOutput = process.env.GITHUB_OUTPUT?.trim()
  if (!githubOutput) return
  const body = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n")
  appendFileSync(githubOutput, `${body}\n`, "utf8")
}

function loadSecretsInput(
  previewChatDatabaseUrl: string,
  previewAuth: NeonAuthUrlBundle
) {
  const workerOrigin = readEnv("PREVIEW_WORKER_ORIGIN")
  const trustedOrigins =
    readEnv("PREVIEW_BETTER_AUTH_TRUSTED_ORIGINS") || workerOrigin

  return buildPreviewWorkerSecrets({
    previewChatDatabaseUrl,
    productionChatDatabaseUrl: readEnv("FLEET_PI_PRODUCTION_CHAT_DATABASE_URL"),
    previewNeonAuthBaseUrl: previewAuth.baseUrl,
    productionNeonAuthBaseUrl: readEnv(
      "FLEET_PI_PRODUCTION_NEON_AUTH_BASE_URL"
    ),
    previewNeonAuthJwksUrl: previewAuth.jwksUrl,
    previewNeonAuthIssuer: previewAuth.issuer,
    neonAuthCookieSecret: readEnv("PREVIEW_NEON_AUTH_COOKIE_SECRET"),
    betterAuthSecret: readEnv("PREVIEW_BETTER_AUTH_SECRET"),
    betterAuthUrl: workerOrigin,
    betterAuthTrustedOrigins: trustedOrigins,
    viteNeonAuthUrl:
      readEnv("PREVIEW_VITE_NEON_AUTH_URL") ||
      readEnv("VITE_NEON_AUTH_URL") ||
      previewAuth.baseUrl,
    neonAiGatewayToken: readEnv("PREVIEW_NEON_AI_GATEWAY_TOKEN"),
    neonAiGatewayBaseUrl: readEnv("PREVIEW_NEON_AI_GATEWAY_BASE_URL"),
  })
}

function uploadPreviewSecrets(
  prNumber: string,
  secrets: Record<string, string>
) {
  const previewName = previewWorkerName(prNumber)
  const sha = readEnv("GITHUB_SHA").slice(0, 7)
  const message = `PR #${prNumber} preview secrets${sha ? ` @ ${sha}` : ""}`
  const wrangler = resolve(webRoot, "node_modules/wrangler/bin/wrangler.js")
  // Isolation inputs are for this validator, not for the Cloudflare CLI.
  const env: NodeJS.ProcessEnv = {}
  for (const name of [
    "PATH",
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "CI",
    "GITHUB_ACTIONS",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
  ]) {
    if (process.env[name] !== undefined) env[name] = process.env[name]
  }

  try {
    execFileSync(
      process.execPath,
      [
        wrangler,
        "preview",
        "secret",
        "bulk",
        "--name",
        previewName,
        "--message",
        message,
      ],
      {
        cwd: webRoot,
        input: JSON.stringify(secrets) + "\n",
        env,
        // Report only a safe diagnostic if the secret-consuming command fails.
        stdio: ["pipe", "ignore", "ignore"],
      }
    )
  } catch {
    throw new PreviewWorkerIsolationError(
      `Failed to upload validated secrets for preview ${previewName}.`
    )
  }
  console.log(`Uploaded preview secrets for ${previewName}.`)
}

function parseSecretListJson(stdout: string): Array<string> {
  const parsed = JSON.parse(stdout) as unknown
  if (Array.isArray(parsed)) {
    return parsed
      .map((entry) => {
        if (typeof entry === "string") return entry
        if (entry && typeof entry === "object" && "name" in entry) {
          const name = (entry as { name?: unknown }).name
          return typeof name === "string" ? name : ""
        }
        return ""
      })
      .filter((name) => name.length > 0)
  }

  if (parsed && typeof parsed === "object") {
    const result = (parsed as { result?: unknown }).result
    if (Array.isArray(result)) {
      return result
        .map((entry) => {
          if (entry && typeof entry === "object" && "name" in entry) {
            const name = (entry as { name?: unknown }).name
            return typeof name === "string" ? name : ""
          }
          return ""
        })
        .filter((name) => name.length > 0)
    }
  }

  throw new PreviewWorkerIsolationError(
    "Could not parse wrangler preview secret list JSON."
  )
}

function runAudit(prNumber: string) {
  const previewName = previewWorkerName(prNumber)
  const stdout = execFileSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "preview",
      "secret",
      "list",
      "--name",
      previewName,
      "--json",
    ],
    {
      cwd: webRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
  )

  const names = parseSecretListJson(stdout)
  const extras = findDisallowedPreviewSecretNames(names)

  if (extras.length > 0) {
    for (const extra of extras) {
      execFileSync(
        "pnpm",
        [
          "exec",
          "wrangler",
          "preview",
          "secret",
          "delete",
          extra,
          "--name",
          previewName,
          "--skip-confirmation",
        ],
        { cwd: webRoot, stdio: "inherit" }
      )
    }
    throw new PreviewWorkerIsolationError(
      `Removed disallowed preview secrets: ${extras.join(", ")}. Re-run preview secret bulk.`
    )
  }

  assertPreviewSecretAllowlist(names)
}

function printPreviewOrigin(deployJsonPath: string) {
  if (!deployJsonPath) {
    throw new PreviewWorkerIsolationError(
      "--deploy-json <path> is required for origin."
    )
  }
  const raw = readFileSync(deployJsonPath, "utf8")
  const payload = parseWranglerJsonOutput(raw)
  const origin = parsePreviewDeployJson(payload)
  if (!origin) {
    throw new PreviewWorkerIsolationError(
      "Could not resolve preview Worker origin from wrangler preview --json output."
    )
  }
  process.stdout.write(`${origin}\n`)
}

async function main() {
  const { command, prNumber, deployJsonPath } = parseArgv()
  const productionChatUrl = readEnv("FLEET_PI_PRODUCTION_CHAT_DATABASE_URL")

  if (command === "origin") {
    printPreviewOrigin(deployJsonPath)
    return
  }

  if (command === "audit") {
    runAudit(prNumber)
    return
  }

  const previewChatUrl = await resolvePreviewChatDatabaseUrl(prNumber)
  assertPreviewChatDatabaseUrl(previewChatUrl, productionChatUrl)

  const previewAuth = resolvePreviewAuthUrls(previewChatUrl)
  const productionAuthBase = readEnv("FLEET_PI_PRODUCTION_NEON_AUTH_BASE_URL")
  if (!productionAuthBase) {
    throw new PreviewWorkerIsolationError(
      "FLEET_PI_PRODUCTION_NEON_AUTH_BASE_URL is required for preview isolation."
    )
  }
  assertPreviewAuthBaseUrl(previewAuth.baseUrl, productionAuthBase)

  if (command === "resolve") {
    // Mask the connection string (and password) before any GITHUB_OUTPUT /
    // stdout so Actions logs never print a usable preview DB credential.
    if (process.env.GITHUB_ACTIONS === "true") {
      process.stdout.write(`::add-mask::${previewChatUrl}\n`)
      try {
        const password = decodeURIComponent(
          new URL(previewChatUrl.replace(/^postgres(ql)?:/i, "http:")).password
        )
        if (password) {
          process.stdout.write(`::add-mask::${password}\n`)
        }
      } catch {
        // Ignore URL parse failures; the full URL mask still applies.
      }
    }
    writeGithubOutput({
      chat_database_url: previewChatUrl,
      neon_auth_base_url: previewAuth.baseUrl,
      neon_auth_jwks_url: previewAuth.jwksUrl,
      neon_auth_issuer: previewAuth.issuer,
    })
    // Do not echo chat_database_url — it includes the role password.
    process.stdout.write(
      `${JSON.stringify({
        neon_auth_base_url: previewAuth.baseUrl,
        neon_auth_jwks_url: previewAuth.jwksUrl,
        neon_auth_issuer: previewAuth.issuer,
      })}\n`
    )
    return
  }

  if (command === "validate") {
    return
  }

  const secrets = loadSecretsInput(previewChatUrl, previewAuth)
  uploadPreviewSecrets(prNumber, secrets)
}

main().catch((error: unknown) => {
  if (error instanceof PreviewWorkerIsolationError) {
    console.error(error.message)
    process.exit(1)
  }
  if (error instanceof Error) {
    console.error(error.message)
    process.exit(1)
  }
  console.error("Preview Worker isolation check failed.")
  process.exit(1)
})
