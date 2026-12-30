import { z } from "zod";

export const workerCapabilities = [
  "1688",
  "aliexpress",
  "shein",
  "ziniao",
  "cloak",
  "shopmell",
  "cloud",
] as const;

export const workerCapabilitySchema = z.enum(workerCapabilities);
export type WorkerCapability = z.infer<typeof workerCapabilitySchema>;

export const jobStatuses = [
  "queued",
  "running",
  "paused_auth",
  "succeeded",
  "failed",
  "cancelled",
] as const;

export const jobStatusSchema = z.enum(jobStatuses);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const jsonObjectSchema = z.record(z.string(), z.unknown());

export const checkpointPayloadSchema = z.object({
  reason: z.string().min(1),
  code: z.string().min(1).optional(),
  screenshotMediaId: z.string().min(1).optional(),
  challenge: z.string().min(1).optional(),
  expiresAt: z.string().datetime().optional(),
  metadata: jsonObjectSchema.optional(),
});

export type CheckpointPayload = z.infer<typeof checkpointPayloadSchema>;

export const workerHeartbeatRequestSchema = z.object({
  workerId: z.string().min(1).max(128),
  capabilities: z.array(workerCapabilitySchema).min(1),
  status: z.enum(["idle", "busy", "draining"]).default("idle"),
  metadata: jsonObjectSchema.optional(),
});

export type WorkerHeartbeatRequest = z.infer<typeof workerHeartbeatRequestSchema>;

export const jobClaimRequestSchema = z.object({
  workerId: z.string().min(1).max(128),
  capabilities: z.array(workerCapabilitySchema).min(1),
  leaseSeconds: z.number().int().min(10).max(3600).default(120),
  waitMs: z.number().int().min(0).max(25_000).optional(),
  preferredCapability: workerCapabilitySchema.optional(),
});

export type JobClaimRequest = z.infer<typeof jobClaimRequestSchema>;

export const jobRecordSchema = z.object({
  id: z.string().uuid(),
  type: z.string().min(1),
  capability: workerCapabilitySchema,
  status: jobStatusSchema,
  payload: jsonObjectSchema,
  result: jsonObjectSchema.nullable(),
  checkpoint: checkpointPayloadSchema.nullable(),
  workerId: z.string().nullable(),
  leaseExpiresAt: z.string().datetime().nullable(),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  errorCode: z.string().nullable(),
  errorDetail: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type JobRecord = z.infer<typeof jobRecordSchema>;

export const workerRuntimeConfigSchema = z.object({
  headless: z.boolean().optional(),
});

export type WorkerRuntimeConfig = z.infer<typeof workerRuntimeConfigSchema>;

export const jobClaimResponseSchema = z.object({
  job: jobRecordSchema.nullable(),
  runtimeConfig: workerRuntimeConfigSchema.optional(),
});

export type JobClaimResponse = z.infer<typeof jobClaimResponseSchema>;

export const jobProgressRequestSchema = z.object({
  workerId: z.string().min(1).max(128),
  status: z.enum(["running", "paused_auth"]).default("running"),
  leaseSeconds: z.number().int().min(10).max(3600).optional(),
  checkpoint: checkpointPayloadSchema.optional(),
  progress: jsonObjectSchema.optional(),
});

export type JobProgressRequest = z.infer<typeof jobProgressRequestSchema>;

export const jobCompleteRequestSchema = z.object({
  workerId: z.string().min(1).max(128),
  result: jsonObjectSchema.default({}),
});

export type JobCompleteRequest = z.infer<typeof jobCompleteRequestSchema>;

export const jobFailRequestSchema = z.object({
  workerId: z.string().min(1).max(128),
  errorCode: z.string().min(1).max(128),
  errorDetail: z.string().min(1),
  retryable: z.boolean().default(false),
});

export type JobFailRequest = z.infer<typeof jobFailRequestSchema>;

export const jobResumeRequestSchema = z.object({
  note: z.string().max(500).optional(),
  metadata: jsonObjectSchema.optional(),
});

export type JobResumeRequest = z.infer<typeof jobResumeRequestSchema>;

export const mediaUploadResponseSchema = z.object({
  mediaId: z.string().min(1),
  relativePath: z.string().min(1),
  sha256: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  mimeType: z.string().min(1),
  url: z.string().min(1),
});

export type MediaUploadResponse = z.infer<typeof mediaUploadResponseSchema>;

export const mediaPrecheckRequestSchema = z.object({
  hashes: z.array(z.string().length(64)).min(1).max(100),
});

export type MediaPrecheckRequest = z.infer<typeof mediaPrecheckRequestSchema>;

export const mediaPrecheckResponseSchema = z.object({
  existing: z.record(z.string(), mediaUploadResponseSchema),
});

export type MediaPrecheckResponse = z.infer<typeof mediaPrecheckResponseSchema>;
