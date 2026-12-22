/** Node.js-only startup work (kept out of the Edge bundle). See instrumentation.ts. */
import { productionConfigProblems } from "./lib/prodcheck";
import { runWorker } from "./lib/push/worker";

if (process.env.APP_ENV === "production") {
  const problems = productionConfigProblems();
  if (problems.length) {
    console.error(`[startup] Refusing to start, production configuration problems:\n - ${problems.join("\n - ")}`);
    process.exit(1);
  }
}

if (process.env.PUSH_WORKER_INLINE === "true") {
  const controller = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => controller.abort());
  runWorker({ signal: controller.signal }).catch((e) => console.error("[push-worker] crashed:", e));
}
