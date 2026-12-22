/**
 * PHASE 2 SCAFFOLD — not wired to any route, no Google API calls, no OAuth.
 *
 * Shows how a Google Business Profile review alert will be routed through the
 * same notification pipeline that complaint submissions use. A future
 * Pub/Sub push endpoint or polling job (with its own OAuth credentials, kept
 * outside Phase 1) would normalise Google's payload into `ReviewAlert` and
 * call `routeReviewAlert`. See docs/PHASE2-GOOGLE-REVIEWS.md.
 */
import { prisma } from "../db";
import { notifyManagement } from "../notifications";

export type ReviewAlert = {
  /** Google location resource name, e.g. "locations/1234567890". Maps to Site.googleLocationId. */
  googleLocationId: string;
  /** Google review resource name, used for de-duplication. */
  reviewName: string;
  starRating: 1 | 2 | 3 | 4 | 5;
  reviewerName: string;
  comment?: string;
};

export type RouteResult =
  | { routed: true; siteId: string; notified: number }
  | { routed: false; reason: "UNKNOWN_LOCATION" | "DUPLICATE" };

export async function routeReviewAlert(alert: ReviewAlert): Promise<RouteResult> {
  const site = await prisma.site.findUnique({
    where: { googleLocationId: alert.googleLocationId },
    select: { id: true, name: true },
  });
  if (!site) return { routed: false, reason: "UNKNOWN_LOCATION" };

  return prisma.$transaction(async (tx) => {
    const seen = await tx.notification.count({ where: { type: "GOOGLE_REVIEW", externalRef: alert.reviewName } });
    if (seen > 0) return { routed: false as const, reason: "DUPLICATE" as const };
    const notified = await notifyManagement(tx, {
      type: "GOOGLE_REVIEW",
      title: `${alert.starRating}★ Google review: ${site.name}`,
      message: `${alert.reviewerName}: ${(alert.comment ?? "(no comment)").slice(0, 200)}`,
      // Phase 2 would add a /reviews/[id] page; until then link to the dashboard filtered by site.
      link: `/dashboard?site=${site.id}`,
      siteId: site.id,
      externalRef: alert.reviewName,
    });
    return { routed: true as const, siteId: site.id, notified };
  });
}
