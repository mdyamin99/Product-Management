import { prisma } from "../../config/prisma.js";
import { redis } from "../../config/redis.js";
import type { ProductEvent } from "./product-event.schema.js";

/**
 * Rolling activity feed written by the RabbitMQ product consumer (or directly
 * when Kafka is not available, e.g. on serverless) and read by
 * `GET /api/products/activity`. Together they make the event flow observable
 * end to end instead of ending in a console line.
 */
export const PRODUCT_ACTIVITY_LIST_KEY = "product:activity";
export const PRODUCT_ACTIVITY_COUNTS_KEY = "product:activity:counts";

/** Entries kept in the feed; older ones fall off the tail. */
const ACTIVITY_LIMIT = 50;
/** Feed and counters expire so Redis never accumulates stale state. */
const ACTIVITY_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface ProductActivityEntry {
  eventId: string;
  type: string;
  productId: number | null;
  occurredAt: string;
  /** Cache/database source, present on fetch events. */
  source?: string;
  /** Product name, present on created/updated events. */
  name?: string;
}

function toEntry(event: ProductEvent): ProductActivityEntry {
  return {
    eventId: event.eventId,
    type: event.type,
    productId: event.productId ?? null,
    occurredAt: event.occurredAt,
    ...(typeof event.data.source === "string"
      ? { source: event.data.source }
      : {}),
    ...(typeof event.data.name === "string" ? { name: event.data.name } : {}),
  };
}

async function recordInDatabase(entry: ProductActivityEntry): Promise<void> {
  const occurredAt = new Date(entry.occurredAt);

  if (Number.isNaN(occurredAt.getTime())) return;

  const cutoff = new Date(Date.now() - ACTIVITY_TTL_SECONDS * 1000);

  await prisma.productActivity.upsert({
    where: { eventId: entry.eventId },
    create: {
      eventId: entry.eventId,
      type: entry.type,
      productId: entry.productId,
      occurredAt,
      source: entry.source ?? null,
      name: entry.name ?? null,
    },
    update: {},
  });

  // Keep the table bounded the same way Redis expires its keys.
  await prisma.productActivity.deleteMany({
    where: { occurredAt: { lt: cutoff } },
  });
}

/**
 * Append one event to the feed and bump its per-type counter. Called from
 * the RabbitMQ handler, or directly from the publisher when Kafka is not
 * reachable (serverless). Failures are logged rather than thrown: a store
 * blip must not fail the message ack or the originating API request.
 */
export async function recordProductActivity(
  event: ProductEvent,
): Promise<void> {
  const entry = toEntry(event);

  if (!redis.isReady) {
    try {
      await recordInDatabase(entry);
    } catch (error) {
      console.error("Failed to record product activity in database:", error);
    }
    return;
  }

  try {
    await redis
      .multi()
      .lPush(PRODUCT_ACTIVITY_LIST_KEY, JSON.stringify(entry))
      .lTrim(PRODUCT_ACTIVITY_LIST_KEY, 0, ACTIVITY_LIMIT - 1)
      .expire(PRODUCT_ACTIVITY_LIST_KEY, ACTIVITY_TTL_SECONDS)
      .hIncrBy(PRODUCT_ACTIVITY_COUNTS_KEY, event.type, 1)
      .expire(PRODUCT_ACTIVITY_COUNTS_KEY, ACTIVITY_TTL_SECONDS)
      .exec();
  } catch (error) {
    console.error("Failed to record product activity in Redis:", error);
  }
}

export interface ProductActivityFeed {
  /** False only when neither Redis nor the database could be read. */
  available: boolean;
  recent: ProductActivityEntry[];
  /** Event type -> how many times it has been consumed, e.g. `{ "product.fetched": 12 }`. */
  counts: Record<string, number>;
}

async function readFromRedis(): Promise<ProductActivityFeed | null> {
  try {
    const [entries, rawCounts] = await Promise.all([
      redis.lRange(PRODUCT_ACTIVITY_LIST_KEY, 0, ACTIVITY_LIMIT - 1),
      redis.hGetAll(PRODUCT_ACTIVITY_COUNTS_KEY),
    ]);

    const recent: ProductActivityEntry[] = [];

    for (const raw of entries) {
      try {
        recent.push(JSON.parse(raw) as ProductActivityEntry);
      } catch {
        // Skip a corrupted entry rather than failing the whole feed.
      }
    }

    const counts: Record<string, number> = {};

    for (const [type, value] of Object.entries(rawCounts)) {
      const parsed = Number(value);

      if (Number.isFinite(parsed)) {
        counts[type] = parsed;
      }
    }

    return { available: true, recent, counts };
  } catch (error) {
    console.error("Failed to read product activity from Redis:", error);
    return null;
  }
}

async function readFromDatabase(): Promise<ProductActivityFeed | null> {
  try {
    const cutoff = new Date(Date.now() - ACTIVITY_TTL_SECONDS * 1000);

    const [rows, grouped] = await Promise.all([
      prisma.productActivity.findMany({
        where: { occurredAt: { gte: cutoff } },
        orderBy: { id: "desc" },
        take: ACTIVITY_LIMIT,
      }),
      prisma.productActivity.groupBy({
        by: ["type"],
        where: { occurredAt: { gte: cutoff } },
        _count: { _all: true },
      }),
    ]);

    const recent: ProductActivityEntry[] = rows.map((row) => ({
      eventId: row.eventId,
      type: row.type,
      productId: row.productId,
      occurredAt: row.occurredAt.toISOString(),
      ...(row.source !== null ? { source: row.source } : {}),
      ...(row.name !== null ? { name: row.name } : {}),
    }));

    const counts: Record<string, number> = {};

    for (const row of grouped) {
      counts[row.type] = row._count._all;
    }

    return { available: true, recent, counts };
  } catch (error) {
    console.error("Failed to read product activity from database:", error);
    return null;
  }
}

export async function readProductActivity(): Promise<ProductActivityFeed> {
  if (redis.isReady) {
    const feed = await readFromRedis();
    if (feed !== null) return feed;
  }

  const fallback = await readFromDatabase();
  if (fallback !== null) return fallback;

  return { available: false, recent: [], counts: {} };
}
