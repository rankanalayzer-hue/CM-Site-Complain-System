/**
 * Push delivery worker: `npm run worker`.
 * Delivers queued Web Push jobs. Safe to restart at any time: jobs are leased, so a job
 * interrupted mid-send is picked up again after the lease (60 s) expires, and the stable
 * notification tag keeps a repeated delivery from showing twice on the phone.
 */
import { runWorker } from "../src/lib/push/worker";
import { pushConfig } from "../src/lib/push/config";
import { productionConfigProblems } from "../src/lib/prodcheck";
import { prisma } from "../src/lib/db";

async function main() {
  if (process.env.APP_ENV === "production") {
    const problems = productionConfigProblems();
    if (problems.length) {
      console.error(`[push-worker] Refusing to start:\n - ${problems.join("\n - ")}`);
      process.exit(1);
    }
  }
  if (!pushConfig().enabled) console.warn("[push-worker] VAPID keys not configured: jobs will be retried/failed until they are.");
  const controller = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      console.log(`[push-worker] ${sig} received, finishing current batch…`);
      controller.abort();
    });
  }
  await runWorker({ signal: controller.signal, pollMs: Number(process.env.PUSH_WORKER_POLL_MS ?? 2000) });
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("[push-worker] fatal:", e);
  process.exit(1);
});
