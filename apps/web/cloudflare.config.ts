import { bindings, defineConfig, exports } from "cf/config"

export default defineConfig(({ isPreview }) => {
  const codemodeWorker = isPreview
    ? process.env.FLEET_PI_CODEMODE_PREVIEW_WORKER?.trim() ||
      "fleet-pi-codemode-preview"
    : "fleet-pi-codemode"

  return {
    worker: {
      name: "fleet-pi-web",
      compatibilityDate: "2026-10-09",
      compatibilityFlags: ["nodejs_compat"],
      entrypoint: "./src/worker.ts",
      domains: isPreview
        ? undefined
        : [{ hostname: "pi.qredence.ai", production: true, previews: false }],
      workersDev: false,
      previewUrls: isPreview,
      placement: { mode: "targeted", region: "aws:us-east-2" },
      observability: {
        enabled: true,
        redactQueryString: true,
        logs: { enabled: true, headSamplingRate: 1 },
        traces: { enabled: true, headSamplingRate: 0.1 },
      },
      // One SQLite Durable Object per user owns that user's Pi Durable storage.
      // Accessed via `ctx.exports.UserPiDurable` so Previews get isolated namespaces.
      exports: {
        UserPiDurable: exports.durableObject({ storage: "sqlite" }),
      },
      // Non-secret config. Secrets (DB URLs, auth, provider keys) go through
      // `cf workers secrets` or `wrangler preview secret`; see docs/deployment.md.
      env: {
        CODEMODE_SANDBOX: bindings.durableObject({
          worker: codemodeWorker,
          exportName: "CodemodeSandbox",
        }),
        FLEET_PI_DEPLOYMENT: bindings.text("cloudflare"),
        NODE_ENV: bindings.text("production"),
        ...(isPreview
          ? {
              // Worker Previews (PR deploys) do not inherit production secrets;
              // CI uploads an allowlisted secret set per preview.
              // See scripts/cloudflare/assert-preview-worker-secrets.ts.
              FLEET_PI_DEPLOYMENT_TRUST_ZONE: bindings.text("preview"),
            }
          : {
              FLEET_PI_SIGN_IN: bindings.rateLimit({
                namespace: "1001",
                simple: { limit: 10, period: 60 },
              }),
              FLEET_PI_CHAT_START: bindings.rateLimit({
                namespace: "1002",
                simple: { limit: 30, period: 60 },
              }),
              FLEET_PI_API_MUTATE: bindings.rateLimit({
                namespace: "1003",
                simple: { limit: 60, period: 60 },
              }),
            }),
      },
    },
  }
})
