import { cloudflareTest } from "@cloudflare/vitest-plugin"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      verbose: false,
      main: "./src/lib/pi/durable/__tests__/user-pi-durable.worker.ts",
      miniflare: {
        compatibilityDate: "2026-10-09",
        compatibilityFlags: ["nodejs_compat"],
        bindings: { FLEET_PI_DEPLOYMENT: "cloudflare" },
        durableObjects: {
          USER_PI_DURABLE: { className: "UserPiDurable", useSQLite: true },
        },
      },
    }),
  ],
  test: {
    include: ["src/**/*.workers.test.ts"],
    retry: 0,
  },
})
