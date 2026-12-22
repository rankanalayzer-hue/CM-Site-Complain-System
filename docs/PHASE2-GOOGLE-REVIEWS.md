# Phase 2: Google Business Profile review alerts (design)

**Phase 1 status:** no Google API calls, no OAuth and no credentials are included. Phase 1 contains only the data hooks and a routing function, which is covered by a test. Everything below is the plan for Phase 2.

## Location → site mapping

Each `Site` has a nullable, unique `googleLocationId` column, which stores the Business Profile location resource name, e.g. `locations/1234567890`.

- Admin fills it in once per site. Phase 2 would add a field to an admin site-settings page; until then, set it in Prisma Studio with `npx prisma studio`.
- Because the column is unique, one Google location can map to at most one site.
- A location that is not mapped is ignored and logged (`UNKNOWN_LOCATION`). It is never sent to everyone.

## Routing an alert

`src/lib/integrations/google-reviews.ts` → `routeReviewAlert(alert)`:

1. Look up the `Site` by `alert.googleLocationId`.
2. De-duplicate on the review's resource name. It is stored as `Notification.externalRef`, so Google retries or re-polls do not notify twice.
3. Call **the same `notifyManagement()`** used for complaints, with `type: GOOGLE_REVIEW`, the site, a title such as `2★ Google review: Bank Stop`, and the reviewer and comment as the message. This writes one notification per active Admin, GM and HR user in one transaction.
4. The existing badge, inbox and auto-refresh show the alert with no UI changes. The inbox already labels `GOOGLE_REVIEW` items.

To change who receives alerts (e.g. only low ratings to GM), call `notifyRoles(db, [...roles], payload)` instead. The routing function is the only place that would change.

## What Phase 2 adds (outside Phase 1)

| Piece | Notes |
|---|---|
| Google Cloud project + Business Profile API access | Needs approval from Google |
| OAuth 2.0 (offline access, refresh token) for the business account | Store the refresh token encrypted, in a secret store or env. Never in the repo |
| Ingestion | Either Pub/Sub push notifications (`NEW_REVIEW`) to e.g. `POST /api/integrations/google/reviews` with a verified JWT, or a scheduled poll of `accounts.locations.reviews.list` |
| Normaliser | Converts Google's payload to `ReviewAlert` (`starRating` "TWO" → 2, etc.) and calls `routeReviewAlert` |
| Admin UI | Set `googleLocationId` per site. Optionally a `/reviews` page; `Notification.link` already points at the site's dashboard until that page exists |
| Optional `Review` table | Keeps the full review text and reply status if management wants to reply in-app |
