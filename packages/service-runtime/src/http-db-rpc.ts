import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "./async-database.js";
import type { LocalServiceDefinition } from "./types.js";

const DEFAULT_MAX_BODY_BYTES = 25 * 1024 * 1024;
const DEFAULT_TX_IDLE_TIMEOUT_MS = 60_000;
const RPC_REQUEST_TIMEOUT_MS = 60_000;

interface EncodedBuffer {
  __ecaRpcType: "Buffer";
  base64: string;
}

interface EncodedDate {
  __ecaRpcType: "Date";
  iso: string;
}

interface EncodedBigInt {
  __ecaRpcType: "BigInt";
  value: string;
}

interface SerializedDbError {
  message: string;
  code?: string;
  detail?: string;
  constraint?: string;
  table?: string;
  column?: string;
  schema?: string;
  routine?: string;
}

export interface RemoteHttpDbConfig {
  rpcUrl: string;
  bearerToken: string;
  internalToken: string;
  sourceEnv: string;
  target: string;
}

export interface HttpDbRpcHandlerOptions {
  txIdleTimeoutMs?: number;
  maxBodyBytes?: number;
}

export interface HttpDbRpcHandler {
  handleRequest: (request: IncomingMessage, response: ServerResponse) => Promise<void>;
  closeAllTransactions: () => Promise<void>;
}

class TxRollbackSignal extends Error {
  constructor(message = "Remote transaction rolled back.") {
    super(message);
    this.name = "TxRollbackSignal";
  }
}

class PayloadTooLargeError extends Error {
  constructor(maxBodyBytes: number) {
    super(`RPC request body exceeded limit of ${maxBodyBytes} bytes.`);
    this.name = "PayloadTooLargeError";
  }
}

export function encodeRpcValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (Buffer.isBuffer(value)) {
    const encoded: EncodedBuffer = {
      __ecaRpcType: "Buffer",
      base64: value.toString("base64"),
    };
    return encoded;
  }
  if (value instanceof Uint8Array) {
    const encoded: EncodedBuffer = {
      __ecaRpcType: "Buffer",
      base64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64"),
    };
    return encoded;
  }
  if (value instanceof Date) {
    const encoded: EncodedDate = {
      __ecaRpcType: "Date",
      iso: value.toISOString(),
    };
    return encoded;
  }
  if (typeof value === "bigint") {
    const encoded: EncodedBigInt = {
      __ecaRpcType: "BigInt",
      value: value.toString(),
    };
    return encoded;
  }
  if (Array.isArray(value)) {
    return value.map((item) => encodeRpcValue(item));
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      if (entry !== undefined) {
        out[key] = encodeRpcValue(entry);
      }
    }
    return out;
  }
  return value;
}

export function decodeRpcValue(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => decodeRpcValue(item));
  }
  const record = value as Record<string, unknown>;
  const marker = record.__ecaRpcType;
  if (marker === "Buffer" && typeof record.base64 === "string") {
    return Buffer.from(record.base64, "base64");
  }
  if (marker === "Date" && typeof record.iso === "string") {
    return new Date(record.iso);
  }
  if (marker === "BigInt" && typeof record.value === "string") {
    return BigInt(record.value);
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    out[key] = decodeRpcValue(entry);
  }
  return out;
}

function serializeDbError(error: unknown): SerializedDbError {
  if (!(error instanceof Error)) {
    return { message: String(error) };
  }
  const source = error as Error & Record<string, unknown>;
  const serialized: SerializedDbError = {
    message: error.message || "Database error",
  };
  for (const field of ["code", "detail", "constraint", "table", "column", "schema", "routine"] as const) {
    const val = source[field];
    if (typeof val === "string" && val.length > 0) {
      serialized[field] = val;
    }
  }
  return serialized;
}

function deserializeDbError(serialized: SerializedDbError): Error {
  const err = new Error(serialized.message || "Database error") as Error & Record<string, unknown>;
  for (const field of ["code", "detail", "constraint", "table", "column", "schema", "routine"] as const) {
    if (serialized[field] !== undefined) {
      err[field] = serialized[field];
    }
  }
  return err;
}

function sendRpcJson(response: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request: IncomingMessage, maxBodyBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > maxBodyBytes) {
      throw new PayloadTooLargeError(maxBodyBytes);
    }
    chunks.push(buffer);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("RPC body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

type TxCommand =
  | { kind: "query"; sql: string; values: unknown[]; resolve: (val: unknown[]) => void; reject: (err: unknown) => void }
  | { kind: "queryOne"; sql: string; values: unknown[]; resolve: (val: unknown) => void; reject: (err: unknown) => void }
  | { kind: "execute"; sql: string; values: unknown[]; resolve: (val: { rowCount: number }) => void; reject: (err: unknown) => void }
  | { kind: "exec"; sql: string; resolve: () => void; reject: (err: unknown) => void }
  | { kind: "commit" }
  | { kind: "rollback"; reason: string };

interface ActiveTransaction {
  txId: string;
  enqueue: (cmd: TxCommand) => Promise<void>;
  resetIdleTimer: () => void;
  abort: (reason: string) => Promise<void>;
  completion: Promise<void>;
}

export function createHttpDbRpcHandler(
  database: AsyncServiceDatabase,
  options: HttpDbRpcHandlerOptions = {},
): HttpDbRpcHandler {
  const txIdleTimeoutMs = options.txIdleTimeoutMs ?? DEFAULT_TX_IDLE_TIMEOUT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const activeTransactions = new Map<string, ActiveTransaction>();

  async function beginTransaction(): Promise<string> {
    const txId = randomUUID();
    const queue: TxCommand[] = [];
    let wakeQueue: (() => void) | null = null;
    let finished = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    let resolveEntered!: () => void;
    let rejectEntered!: (err: unknown) => void;
    const enteredPromise = new Promise<void>((resolve, reject) => {
      resolveEntered = resolve;
      rejectEntered = reject;
    });
    let entered = false;

    const pushCommand = (cmd: TxCommand) => {
      queue.push(cmd);
      const wake = wakeQueue;
      wakeQueue = null;
      wake?.();
    };

    const nextCommand = async (): Promise<TxCommand> => {
      while (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wakeQueue = resolve;
        });
      }
      return queue.shift()!;
    };

    const resetIdleTimer = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
      }
      if (finished || txIdleTimeoutMs <= 0) {
        return;
      }
      idleTimer = setTimeout(() => {
        if (!finished) {
          pushCommand({ kind: "rollback", reason: "Remote transaction idle timeout." });
        }
      }, txIdleTimeoutMs);
      idleTimer.unref?.();
    };

    const completion = (async () => {
      try {
        await database.transaction(async (tx) => {
          entered = true;
          resolveEntered();
          resetIdleTimer();

          while (true) {
            const cmd = await nextCommand();
            resetIdleTimer();
            if (cmd.kind === "commit") {
              return;
            }
            if (cmd.kind === "rollback") {
              throw new TxRollbackSignal(cmd.reason);
            }
            try {
              if (cmd.kind === "query") {
                cmd.resolve(await tx.query(cmd.sql, cmd.values));
              } else if (cmd.kind === "queryOne") {
                cmd.resolve(await tx.queryOne(cmd.sql, cmd.values));
              } else if (cmd.kind === "execute") {
                cmd.resolve(await tx.execute(cmd.sql, cmd.values));
              } else if (cmd.kind === "exec") {
                await tx.exec(cmd.sql);
                cmd.resolve();
              }
            } catch (opError) {
              cmd.reject(opError);
            }
          }
        });
      } catch (err) {
        if (!entered) {
          rejectEntered(err);
          throw err;
        }
        if (err instanceof TxRollbackSignal) {
          return;
        }
        throw err;
      } finally {
        finished = true;
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = undefined;
        }
        activeTransactions.delete(txId);
        // Reject any queued operations still waiting if transaction exited early.
        while (queue.length > 0) {
          const leftover = queue.shift()!;
          if ("reject" in leftover) {
            leftover.reject(new Error("Transaction already closed."));
          }
        }
      }
    })();

    // Prevent unhandled rejection if rollback/cleanup fails when no caller is awaiting completion directly.
    completion.catch(() => undefined);

    const handle: ActiveTransaction = {
      txId,
      resetIdleTimer,
      completion,
      enqueue: async (cmd) => {
        if (finished) {
          throw new Error(`Transaction ${txId} is already closed.`);
        }
        pushCommand(cmd);
      },
      abort: async (reason) => {
        if (!finished) {
          pushCommand({ kind: "rollback", reason });
        }
        await completion.catch(() => undefined);
      },
    };

    activeTransactions.set(txId, handle);
    try {
      await enteredPromise;
    } catch (err) {
      activeTransactions.delete(txId);
      throw err;
    }
    return txId;
  }

  function getTxOrThrow(body: Record<string, unknown>): ActiveTransaction {
    const txId = typeof body.txId === "string" ? body.txId.trim() : "";
    if (!txId) {
      throw new Error("txId is required.");
    }
    const tx = activeTransactions.get(txId);
    if (!tx) {
      throw new Error(`Unknown or expired transaction: ${txId}`);
    }
    return tx;
  }

  function parseSqlAndValues(body: Record<string, unknown>, withValues: boolean): { sql: string; values: unknown[] } {
    const sql = typeof body.sql === "string" ? body.sql : "";
    if (!sql) {
      throw new Error("sql must be a non-empty string.");
    }
    const rawValues = withValues && Array.isArray(body.values) ? body.values : [];
    const values = decodeRpcValue(rawValues) as unknown[];
    return { sql, values };
  }

  return {
    async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(request, maxBodyBytes);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendRpcJson(response, 413, { error: { message: err.message } });
          return;
        }
        sendRpcJson(response, 400, {
          error: { message: err instanceof Error ? err.message : "Invalid JSON request body." },
        });
        return;
      }

      const op = typeof body.op === "string" ? body.op.trim() : "";
      if (!op) {
        sendRpcJson(response, 400, { error: { message: "op is required." } });
        return;
      }

      try {
        switch (op) {
          case "query": {
            const { sql, values } = parseSqlAndValues(body, true);
            const rows = await database.query(sql, values);
            sendRpcJson(response, 200, { rows: encodeRpcValue(rows) });
            return;
          }
          case "queryOne": {
            const { sql, values } = parseSqlAndValues(body, true);
            const row = await database.queryOne(sql, values);
            sendRpcJson(response, 200, { row: row === undefined ? null : encodeRpcValue(row) });
            return;
          }
          case "execute": {
            const { sql, values } = parseSqlAndValues(body, true);
            const result = await database.execute(sql, values);
            sendRpcJson(response, 200, { rowCount: result.rowCount });
            return;
          }
          case "exec": {
            const { sql } = parseSqlAndValues(body, false);
            await database.exec(sql);
            sendRpcJson(response, 200, { ok: true });
            return;
          }
          case "tx_begin": {
            const txId = await beginTransaction();
            sendRpcJson(response, 200, { txId });
            return;
          }
          case "tx_query": {
            const tx = getTxOrThrow(body);
            const { sql, values } = parseSqlAndValues(body, true);
            const rows = await new Promise<unknown[]>((resolve, reject) => {
              tx.enqueue({ kind: "query", sql, values, resolve, reject }).catch(reject);
            });
            sendRpcJson(response, 200, { rows: encodeRpcValue(rows) });
            return;
          }
          case "tx_queryOne": {
            const tx = getTxOrThrow(body);
            const { sql, values } = parseSqlAndValues(body, true);
            const row = await new Promise<unknown>((resolve, reject) => {
              tx.enqueue({ kind: "queryOne", sql, values, resolve, reject }).catch(reject);
            });
            sendRpcJson(response, 200, { row: row === undefined ? null : encodeRpcValue(row) });
            return;
          }
          case "tx_execute": {
            const tx = getTxOrThrow(body);
            const { sql, values } = parseSqlAndValues(body, true);
            const result = await new Promise<{ rowCount: number }>((resolve, reject) => {
              tx.enqueue({ kind: "execute", sql, values, resolve, reject }).catch(reject);
            });
            sendRpcJson(response, 200, { rowCount: result.rowCount });
            return;
          }
          case "tx_exec": {
            const tx = getTxOrThrow(body);
            const { sql } = parseSqlAndValues(body, false);
            await new Promise<void>((resolve, reject) => {
              tx.enqueue({ kind: "exec", sql, resolve, reject }).catch(reject);
            });
            sendRpcJson(response, 200, { ok: true });
            return;
          }
          case "tx_commit": {
            const tx = getTxOrThrow(body);
            await tx.enqueue({ kind: "commit" });
            await tx.completion;
            sendRpcJson(response, 200, { ok: true });
            return;
          }
          case "tx_rollback": {
            const txId = typeof body.txId === "string" ? body.txId.trim() : "";
            const tx = txId ? activeTransactions.get(txId) : undefined;
            if (!tx) {
              sendRpcJson(response, 200, { ok: true });
              return;
            }
            await tx.enqueue({ kind: "rollback", reason: "Remote transaction rolled back by client." });
            await tx.completion.catch(() => undefined);
            sendRpcJson(response, 200, { ok: true });
            return;
          }
          default: {
            sendRpcJson(response, 400, { error: { message: `Unsupported RPC op: ${op}` } });
            return;
          }
        }
      } catch (err) {
        sendRpcJson(
          response,
          422,
          { error: serializeDbError(err) },
          { "x-eca-db-error": "1" },
        );
      }
    },

    async closeAllTransactions(): Promise<void> {
      const transactions = [...activeTransactions.values()];
      await Promise.all(
        transactions.map((tx) => tx.abort("HTTP DB RPC server shutting down.")),
      );
    },
  };
}

export function resolveRemoteHttpDbConfig(
  definition: LocalServiceDefinition,
  environment: NodeJS.ProcessEnv = process.env,
): RemoteHttpDbConfig | undefined {
  const serviceEnvPrefix = definition.serviceName.replace(/-/g, "_").toUpperCase();
  const remoteEnvKey = `${serviceEnvPrefix}_REMOTE_DB_URL`;
  const rawBaseUrl = environment[remoteEnvKey]?.trim();
  if (!rawBaseUrl) {
    return undefined;
  }

  const bearerEnvKey = `${serviceEnvPrefix}_TOKEN`;
  const bearerToken = environment[bearerEnvKey]?.trim();
  if (!bearerToken) {
    throw new Error(
      `Missing bearer token ${bearerEnvKey} required by ${remoteEnvKey}.`,
    );
  }

  const internalToken = environment.INTERNAL_API_TOKEN?.trim();
  if (!internalToken) {
    throw new Error(
      `Missing INTERNAL_API_TOKEN required by ${remoteEnvKey}.`,
    );
  }

  const rpcUrl = `${rawBaseUrl.replace(/\/+$/, "")}/v1/internal/db/rpc`;
  let target = "remote-http";
  try {
    const parsed = new URL(rpcUrl);
    target = `${parsed.host}${parsed.pathname}`;
  } catch {
    throw new Error(`Invalid URL in ${remoteEnvKey}: ${rawBaseUrl}`);
  }

  return {
    rpcUrl,
    bearerToken,
    internalToken,
    sourceEnv: remoteEnvKey,
    target,
  };
}

export function createRemoteHttpServiceDatabase(config: RemoteHttpDbConfig): AsyncServiceDatabase {
  async function rpc<T>(op: string, payload: Record<string, unknown> = {}): Promise<T> {
    const body = JSON.stringify({
      op,
      ...payload,
      ...(payload.values !== undefined ? { values: encodeRpcValue(payload.values) } : {}),
    });

    const response = await fetch(config.rpcUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.bearerToken}`,
        "x-internal-token": config.internalToken,
        "content-type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(RPC_REQUEST_TIMEOUT_MS),
    });

    if (response.headers.get("x-eca-db-error") === "1") {
      const errorPayload = await response.json() as { error?: SerializedDbError };
      throw deserializeDbError(errorPayload.error ?? { message: "Remote database error." });
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `Remote DB RPC ${op} failed with HTTP ${response.status}: ${text || response.statusText}`,
      );
    }

    return await response.json() as T;
  }

  function createQueryable(txId?: string): AsyncDatabaseQueryable {
    const prefix = txId ? "tx_" : "";
    const extra = txId ? { txId } : {};

    return {
      async query<T extends Record<string, unknown> = Record<string, unknown>>(
        sql: string,
        values: unknown[] = [],
      ): Promise<T[]> {
        const res = await rpc<{ rows: unknown }>(`${prefix}query`, { ...extra, sql, values });
        return decodeRpcValue(res.rows) as T[];
      },
      async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
        sql: string,
        values: unknown[] = [],
      ): Promise<T | undefined> {
        const res = await rpc<{ row: unknown }>(`${prefix}queryOne`, { ...extra, sql, values });
        if (res.row === null || res.row === undefined) {
          return undefined;
        }
        return decodeRpcValue(res.row) as T;
      },
      async execute(sql: string, values: unknown[] = []): Promise<{ rowCount: number }> {
        const res = await rpc<{ rowCount: number }>(`${prefix}execute`, { ...extra, sql, values });
        return { rowCount: res.rowCount ?? 0 };
      },
      async exec(sql: string): Promise<void> {
        await rpc<{ ok: boolean }>(`${prefix}exec`, { ...extra, sql });
      },
    };
  }

  const rootQueryable = createQueryable();

  return {
    dialect: "postgresql",
    ...rootQueryable,
    async transaction<T>(fn: (tx: AsyncDatabaseQueryable) => Promise<T>): Promise<T> {
      const { txId } = await rpc<{ txId: string }>("tx_begin");
      const txQueryable = createQueryable(txId);
      try {
        const result = await fn(txQueryable);
        await rpc<{ ok: boolean }>("tx_commit", { txId });
        return result;
      } catch (err) {
        await rpc<{ ok: boolean }>("tx_rollback", { txId }).catch(() => undefined);
        throw err;
      }
    },
    async close(): Promise<void> {
      // Remote HTTP DB client is stateless across requests.
    },
  };
}
