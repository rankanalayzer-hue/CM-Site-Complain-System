/**
 * Runs once when the Next.js server starts.
 * - APP_ENV=production: refuse to start with an unsafe configuration.
 * - PUSH_WORKER_INLINE=true: run the push delivery worker inside the web process
 *   (convenient for local use). In hosting, run the separate `npm run worker` service instead.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}
