import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * SQLite allows one writer at a time. With Prisma's default connection pool,
 * concurrent interactive transactions (complaint submission) contend for the
 * write lock and time out under load. A single connection makes them queue
 * instead. On PostgreSQL the pool is kept small unless the URL sets connection_limit:
 * Prisma sizes it by CPU count, which on a shared host exceeds a hosted database's limit.
 */
function datasourceUrl(): string | undefined {
  const url = process.env.DATABASE_URL;
  if (!url || /[?&]connection_limit=/.test(url)) return url;
  const limit = url.startsWith("file:") ? 1 : 5;
  return `${url}${url.includes("?") ? "&" : "?"}connection_limit=${limit}`;
}

export const prisma = globalForPrisma.prisma ?? new PrismaClient({ datasourceUrl: datasourceUrl() });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

/** Either the root client or an interactive-transaction client. */
export type Db = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;
