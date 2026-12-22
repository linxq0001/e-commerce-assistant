import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import {
  claimNextPersistedJob,
  completePersistedJob,
  failPersistedJob,
  pausePersistedJobForAuth,
  resolveWorkerIdentity,
  type AsyncServiceDatabase,
} from "@commerce/service-runtime";
import {
  handleRadarRequest,
  type RadarRouteDependencies,
} from "./radar/radar-routes.js";

export const CLOUD_SELECTION_RADAR_JOB_KIND = "selection.radar_command";

export interface CloudSelectionRadarPayload {
  method: string;
  path: string;
  body?: unknown;
}

export interface RadarCommandExecutionResult {
  status: number;
  body: unknown;
}

export interface ProcessCloudSelectionJobsOptions {
  now: Date;
  workerId?: string;
  capabilities?: string[];
  radarDeps?: RadarRouteDependencies;
  executeRadarCommand?: (
    payload: CloudSelectionRadarPayload,
  ) => Promise<RadarCommandExecutionResult>;
}

export async function processCloudSelectionJobs(
  database: AsyncServiceDatabase,
  options: ProcessCloudSelectionJobsOptions,
): Promise<boolean> {
  const identity = resolveWorkerIdentity();
  const job = await claimNextPersistedJob<CloudSelectionRadarPayload>(database, {
    workerId: options.workerId ?? identity.workerId,
    capabilities: options.capabilities ?? identity.capabilities,
    kinds: [CLOUD_SELECTION_RADAR_JOB_KIND],
    now: options.now,
  });
  if (!job) {
    return false;
  }

  const executor =
    options.executeRadarCommand
    ?? (options.radarDeps
      ? createInProcessRadarExecutor(database, options.radarDeps)
      : createDefaultLocalRadarExecutor());

  try {
    const result = await executor(job.payload);
    if (result.status === 401 || result.status === 409 || isPausedAuthPayload(result.body)) {
      await pausePersistedJobForAuth(database, job.jobId, {
        checkpoint: {
          stage: "radar_command",
          path: job.payload.path,
          httpStatus: result.status,
        },
        reason: extractDetail(result.body) ?? `Radar command paused with status ${result.status}.`,
        now: options.now,
      });
      return true;
    }
    if (result.status >= 400) {
      await failPersistedJob(
        database,
        job.jobId,
        extractDetail(result.body) ?? `Radar command failed with status ${result.status}.`,
        options.now,
      );
      return true;
    }
    await completePersistedJob(database, job.jobId, result, options.now);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/ziniao|captcha|login|profile.*busy/i.test(message)) {
      await pausePersistedJobForAuth(database, job.jobId, {
        checkpoint: {
          stage: "radar_command",
          path: job.payload.path,
        },
        reason: message,
        now: options.now,
      });
      return true;
    }
    await failPersistedJob(database, job.jobId, message, options.now);
    return true;
  }
}

export function createInProcessRadarExecutor(
  database: AsyncServiceDatabase,
  radarDeps: RadarRouteDependencies,
): (payload: CloudSelectionRadarPayload) => Promise<RadarCommandExecutionResult> {
  return async (payload) => {
    const normalizedPath = payload.path.startsWith("/") ? payload.path : `/${payload.path}`;
    const method = (payload.method || "POST").toUpperCase();
    const rawBody =
      payload.body === undefined
        ? ""
        : typeof payload.body === "string"
          ? payload.body
          : JSON.stringify(payload.body);

    const stream = Readable.from(rawBody ? [Buffer.from(rawBody, "utf8")] : []);
    const fakeRequest = Object.assign(stream, {
      method,
      url: normalizedPath,
      headers: {
        "content-type": "application/json; charset=utf-8",
      },
    }) as unknown as IncomingMessage;

    let statusCode = 200;
    const chunks: Buffer[] = [];
    const headers: Record<string, string | number | readonly string[]> = {};
    const fakeResponse = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(code: number) {
        statusCode = code;
      },
      setHeader(name: string, value: string | number | readonly string[]) {
        headers[name.toLowerCase()] = value;
        return fakeResponse;
      },
      getHeader(name: string) {
        return headers[name.toLowerCase()];
      },
      writeHead(code: number, responseHeaders?: Record<string, string | number | readonly string[]>) {
        statusCode = code;
        if (responseHeaders) {
          for (const [k, v] of Object.entries(responseHeaders)) {
            headers[k.toLowerCase()] = v;
          }
        }
        return fakeResponse;
      },
      write(chunk: string | Buffer) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
        return true;
      },
      end(chunk?: string | Buffer) {
        if (chunk !== undefined) {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
        }
        return fakeResponse;
      },
    } as unknown as ServerResponse;

    const url = new URL(normalizedPath, "http://in-process.local");
    const handled = await handleRadarRequest(fakeRequest, fakeResponse, database, url, radarDeps);
    if (!handled) {
      return {
        status: 404,
        body: {
          code: "not_found",
          detail: `Unsupported radar route: ${method} ${normalizedPath}`,
        },
      };
    }

    const text = Buffer.concat(chunks).toString("utf8");
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: statusCode, body };
  };
}

function createDefaultLocalRadarExecutor(): (
  payload: CloudSelectionRadarPayload,
) => Promise<RadarCommandExecutionResult> {
  return async (payload) => {
    const baseUrl = (process.env.SELECTION_SERVICE_URL ?? "http://127.0.0.1:4103").replace(/\/+$/, "");
    const token = process.env.SELECTION_SERVICE_TOKEN ?? "";
    const normalizedPath = payload.path.startsWith("/") ? payload.path : `/${payload.path}`;
    const response = await fetch(`${baseUrl}${normalizedPath}`, {
      method: payload.method || "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      ...(payload.body !== undefined ? { body: JSON.stringify(payload.body) } : {}),
      signal: AbortSignal.timeout(180_000),
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body };
  };
}

function isPausedAuthPayload(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const code = String((body as Record<string, unknown>).code ?? "");
  return /login|auth|captcha|profile_busy|profile_in_use|ziniao/i.test(code);
}

function extractDetail(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const detail = record.detail ?? record.message ?? record.error;
  return typeof detail === "string" && detail.trim() ? detail.trim() : null;
}
