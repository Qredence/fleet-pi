import { resolve } from "node:path"

import { cloudflare } from "@cloudflare/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import viteReact from "@vitejs/plugin-react"
import { config as dotenvConfig } from "dotenv"
import { visualizer } from "rollup-plugin-visualizer"
import { tempoVitePlugin } from "tempo-sdk"
import { defineConfig } from "vite"

import { workerGlobalScopeShims } from "./scripts/cloudflare/worker-global-scope-shims.ts"

const repoRoot = resolve(import.meta.dirname, "../..")

// Load repo-root env files for server-side routes (.env.local overrides .env)
dotenvConfig({ path: resolve(repoRoot, ".env"), override: false })
// Validation launches pin auth/mirror env vars to empty via process env; the
// flag keeps .env.local from re-injecting them (default behavior unchanged).
const preserveProcessEnv = process.env.FLEET_PI_VALIDATION_PRESERVE_ENV === "1"
dotenvConfig({
  path: resolve(repoRoot, ".env.local"),
  override: !preserveProcessEnv,
})

// Ensure server-side code resolves projectRoot to the monorepo root, not apps/web/
if (!process.env.FLEET_PI_REPO_ROOT) {
  process.env.FLEET_PI_REPO_ROOT = repoRoot
}

const config = defineConfig(({ command }) => ({
  // Env files live at the monorepo root, so load VITE_-prefixed client vars
  // (e.g. VITE_PUBLIC_POSTHOG_KEY) from there instead of apps/web.
  envDir: repoRoot,
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    watch: {
      // Settings → Providers writes .env.local at runtime. Restarting mid-POST
      // aborts the browser fetch ("Failed to fetch") even when credentials saved.
      // process.env is updated in-memory by updateEnvVars; a restart is unnecessary.
      ignored: [
        resolve(repoRoot, ".env"),
        resolve(repoRoot, ".env.local"),
        "**/.env",
        "**/.env.local",
      ],
    },
  },
  plugins: [
    ...(process.env.FLEET_PI_TARGET === "cloudflare"
      ? [
          cloudflare({
            viteEnvironment: { name: "ssr" },
            types: { generate: false },
            auxiliaryWorkers: [
              {
                config: {
                  name: "fleet-pi-codemode",
                  compatibilityDate: "2026-10-09",
                  compatibilityFlags: ["nodejs_compat"],
                  entrypoint: "./src/lib/pi/durable/codemode.worker.ts",
                  workersDev: false,
                  previewUrls: false,
                  exports: {
                    CodemodeSandbox: {
                      type: "durable-object",
                      storage: "sqlite",
                    },
                  },
                },
                devOnly: true,
              },
            ],
          }),
          workerGlobalScopeShims(),
        ]
      : []),
    ...(command === "serve" ? [tempoVitePlugin()] : []),
    tailwindcss(),
    tanstackStart({
      router: {
        routeFileIgnorePattern:
          "(^|/)__tests__(/|$)|\\.(test|spec)\\.(ts|tsx)$",
      },
    }),
    viteReact(),
    ...(process.env.ANALYZE === "1"
      ? [
          visualizer({
            filename: "bundle-report/stats.html",
            open: false,
            gzipSize: true,
            brotliSize: true,
          }),
        ]
      : []),
  ],
  ...(process.env.FLEET_PI_TARGET === "cloudflare"
    ? {
        environments: {
          ssr: {
            build: {
              sourcemap: true,
              rolldownOptions: {
                // Keep stack-trace mappings below Cloudflare's 60 MiB cap.
                output: { sourcemapExcludeSources: true },
              },
            },
            // workerd leaves import.meta.url undefined in bundled modules;
            // Node-oriented deps (pi-coding-agent config) derive paths from it
            // at module load.
            define: {
              "import.meta.url": JSON.stringify("file:///bundle/worker.js"),
              "process.env.FLEET_PI_DEPLOYMENT": JSON.stringify("cloudflare"),
            },
          },
        },
      }
    : {}),
  ssr:
    process.env.FLEET_PI_TARGET === "cloudflare"
      ? undefined
      : {
          external: [
            "@daytona/sdk",
            "@daytona/api-client",
            "@daytona/toolbox-api-client",
          ],
        },
}))

export default config
