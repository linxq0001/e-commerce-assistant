import {
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
  index,
} from "drizzle-orm/pg-core";
import type { CheckpointPayload } from "@commerce/contracts";

export const platformSchema = pgSchema("platform");

export const platformJobs = platformSchema.table(
  "jobs",
  {
    id: uuid("id").primaryKey(),
    type: text("type").notNull(),
    capability: text("capability").notNull(),
    status: text("status").notNull().default("queued"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb("result").$type<Record<string, unknown> | null>(),
    checkpoint: jsonb("checkpoint").$type<CheckpointPayload | null>(),
    workerId: text("worker_id"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    errorCode: text("error_code"),
    errorDetail: text("error_detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("platform_jobs_status_capability_idx").on(
      table.status,
      table.capability,
      table.createdAt,
    ),
    index("platform_jobs_lease_idx").on(table.status, table.leaseExpiresAt),
  ],
);

export const platformWorkers = platformSchema.table("workers", {
  workerId: text("worker_id").primaryKey(),
  capabilities: text("capabilities").array().notNull().default([]),
  status: text("status").notNull().default("idle"),
  lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const platformMedia = platformSchema.table("media", {
  mediaId: text("media_id").primaryKey(),
  relativePath: text("relative_path").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  sha256: text("sha256").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
