import { createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { StoreRequestError } from "../errors.js";
import {
  SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
  SHEIN_OPENAPI_PROD_BASE_URL,
  SHEIN_OPENAPI_TEST_AUTHORIZE_BASE_URL,
  SHEIN_OPENAPI_TEST_BASE_URL,
  type SheinOpenApiConfig,
  type SheinOpenApiEnvironment,
  type SheinOpenApiSignature,
  type SheinOpenApiStoreCredentials,
} from "./types.js";

const SHEIN_AES_IV = Buffer.from("space-station-default-iv", "utf8").subarray(0, 16);
const SHEIN_MAX_WINDOW_MS = 48 * 60 * 60 * 1_000 - 1_000; // 47h 59m 59s, strictly <= 48h
const UTC_PLUS_8_OFFSET_MS = 8 * 60 * 60 * 1_000;

export function clean(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).trim();
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function finiteNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function amount(value: unknown): number {
  const parsed = Number(clean(value).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function pickLocalizedText(
  rawList: unknown,
  valueKeys: string[],
  preferredLanguages: string[],
): string {
  if (!Array.isArray(rawList) || !rawList.length) return "";
  const items = rawList
    .map(asRecord)
    .map((entry) => {
      const language = clean(entry.language).toLowerCase();
      const text = valueKeys.map((key) => clean(entry[key])).find(Boolean) ?? "";
      return { language, text };
    })
    .filter((entry) => Boolean(entry.text));
  if (!items.length) return "";
  for (const lang of preferredLanguages) {
    const found = items.find((entry) => entry.language === lang || entry.language.startsWith(`${lang}-`));
    if (found) return found.text;
  }
  return items[0]!.text;
}

export function normalizeApiPath(apiPath: string): string {
  const withoutQuery = apiPath.split("?")[0] ?? apiPath;
  return withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`;
}

export function createSheinOpenApiConfigFromEnv(
  envSource: Record<string, string | undefined> = process.env,
): SheinOpenApiConfig | undefined {
  const appId = envSource.SHEIN_OPENAPI_APP_ID?.trim();
  const appSecret = envSource.SHEIN_OPENAPI_APP_SECRET?.trim();
  if (!appId || !appSecret) return undefined;

  const env: SheinOpenApiEnvironment =
    envSource.SHEIN_OPENAPI_ENV?.trim().toLowerCase() === "test" ? "test" : "prod";
  const baseUrl = (
    envSource.SHEIN_OPENAPI_BASE_URL?.trim()
    || (env === "test" ? SHEIN_OPENAPI_TEST_BASE_URL : SHEIN_OPENAPI_PROD_BASE_URL)
  ).replace(/\/+$/, "");
  const authorizeBaseUrl = (
    envSource.SHEIN_OPENAPI_AUTHORIZE_BASE_URL?.trim()
    || (env === "test" ? SHEIN_OPENAPI_TEST_AUTHORIZE_BASE_URL : SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL)
  ).replace(/\/+$/, "");
  const proxyUrl = envSource.SHEIN_OPENAPI_PROXY_URL?.trim() || undefined;

  return {
    env,
    baseUrl,
    authorizeBaseUrl,
    appId,
    appSecret,
    ...(proxyUrl ? { proxyUrl } : {}),
  };
}

export function signSheinOpenApiRequest(input: {
  id: string;
  secret: string;
  apiPath: string;
  timestamp?: string;
  randomKey?: string;
}): SheinOpenApiSignature {
  const timestamp = input.timestamp ?? String(Date.now());
  const randomKey = input.randomKey ?? randomBytes(3).toString("hex").slice(0, 5);
  const pathWithoutQuery = normalizeApiPath(input.apiPath);
  const signString = `${input.id}&${timestamp}&${pathWithoutQuery}`;
  const hmacKey = `${input.secret}${randomKey}`;
  const hashHex = createHmac("sha256", hmacKey).update(signString, "utf8").digest("hex");
  const base64Hash = Buffer.from(hashHex, "utf8").toString("base64");
  return {
    timestamp,
    randomKey,
    signature: `${randomKey}${base64Hash}`,
  };
}

export function decryptSheinSecretKey(encryptedSecretKey: string, appSecret: string): string {
  const keyBuffer = Buffer.alloc(16, 0);
  Buffer.from(appSecret, "utf8").copy(keyBuffer, 0, 0, 16);
  const decipher = createDecipheriv("aes-128-cbc", keyBuffer, SHEIN_AES_IV);
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedSecretKey.trim(), "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function buildSheinAuthorizeUrl(input: {
  authorizeBaseUrl?: string;
  appId: string;
  redirectUrl: string;
  state: string;
}): string {
  const base = (input.authorizeBaseUrl ?? SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL).replace(/\/+$/, "");
  const encodedRedirect = Buffer.from(input.redirectUrl, "utf8").toString("base64");
  return `${base}/#/empower?appid=${encodeURIComponent(input.appId)}&redirectUrl=${encodeURIComponent(encodedRedirect)}&state=${encodeURIComponent(input.state)}`;
}

export function formatSheinUtc8DateTime(epochMs: number): string {
  const shifted = new Date(epochMs + UTC_PLUS_8_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  const hours = String(shifted.getUTCHours()).padStart(2, "0");
  const minutes = String(shifted.getUTCMinutes()).padStart(2, "0");
  const seconds = String(shifted.getUTCSeconds()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

export function splitSheinOrderWindows(
  fromIso: string,
  toIso: string,
): Array<{ startTime: string; endTime: string }> {
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) return [];

  const startMs = Math.floor(fromMs / 1_000) * 1_000;
  const endMs = Math.max(startMs + 1_000, Math.floor(toMs / 1_000) * 1_000);

  const slices: Array<{ startTime: string; endTime: string }> = [];
  let cursorMs = startMs;
  while (cursorMs < endMs) {
    const sliceEndMs = Math.min(endMs, cursorMs + SHEIN_MAX_WINDOW_MS);
    slices.push({
      startTime: formatSheinUtc8DateTime(cursorMs),
      endTime: formatSheinUtc8DateTime(sliceEndMs),
    });
    if (sliceEndMs >= endMs) break;
    cursorMs = sliceEndMs + 1_000;
    if (cursorMs >= endMs) {
      slices.push({
        startTime: formatSheinUtc8DateTime(endMs - 1_000),
        endTime: formatSheinUtc8DateTime(endMs),
      });
      break;
    }
  }
  return slices;
}

export interface OpenApiTransport {
  readonly baseUrl: string;
  readonly authorizeBaseUrl: string;
  readonly timeoutMs: number;
  readonly now: () => number;
  getBusinessApi<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    extraHeaders?: Record<string, string>,
  ): Promise<T>;
  postBusinessApi<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    body?: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
  ): Promise<T>;
  postBusinessApiEnvelope<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    body?: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
  ): Promise<{ info: T; msg: string; traceId: string; code: string }>;
  postMultipartBusinessApi<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    formData: FormData,
    extraHeaders?: Record<string, string>,
  ): Promise<T>;
  exchangeTempToken(tempToken: string): Promise<{
    openKeyId: string;
    secretKey: string;
    supplierId?: string;
    rawInfo: Record<string, unknown>;
  }>;
}

export function createOpenApiTransport(config: SheinOpenApiConfig): OpenApiTransport {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const authorizeBaseUrl = config.authorizeBaseUrl.replace(/\/+$/, "");
  const timeoutMs = config.timeoutMs ?? 15_000;
  const now = config.now ?? (() => Date.now());
  const randomKey = config.randomKey;

  let cachedProxyDispatcher: unknown | undefined;

  async function resolveDispatcher(): Promise<unknown | undefined> {
    if (!config.proxyUrl || config.fetchImpl) return undefined;
    if (cachedProxyDispatcher) return cachedProxyDispatcher;
    try {
      const undiciModuleName = "undici";
      const undici = (await import(undiciModuleName)) as {
        ProxyAgent?: new (uri: string) => unknown;
      };
      if (!undici.ProxyAgent) return undefined;
      cachedProxyDispatcher = new undici.ProxyAgent(config.proxyUrl);
      return cachedProxyDispatcher;
    } catch {
      throw new StoreRequestError(
        "shein_openapi_proxy_unavailable",
        "SHEIN_OPENAPI_PROXY_URL is configured, but undici ProxyAgent is not available in this runtime.",
        409,
      );
    }
  }

  function parseResponseEnvelope<T>(
    normalizedPath: string,
    response: Response,
    rawText: string,
  ): { info: T; msg: string; traceId: string; code: string } {
    let payload: Record<string, unknown>;
    try {
      payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      throw new StoreRequestError(
        "shein_openapi_invalid_response",
        `SHEIN OpenAPI returned non-JSON response (HTTP ${response.status}).`,
        409,
        { apiPath: normalizedPath, status: response.status },
      );
    }

    if (!response.ok) {
      throw new StoreRequestError(
        "shein_openapi_http_error",
        clean(payload.msg) || `SHEIN OpenAPI HTTP ${response.status}`,
        409,
        {
          apiPath: normalizedPath,
          status: response.status,
          sheinCode: clean(payload.code),
          traceId: clean(payload.traceId),
        },
      );
    }

    const code = clean(payload.code);
    if (code !== "0") {
      throw new StoreRequestError(
        "shein_openapi_rejected",
        clean(payload.msg) || `SHEIN OpenAPI rejected request with code ${code || "unknown"}.`,
        409,
        {
          apiPath: normalizedPath,
          status: response.status,
          sheinCode: code,
          traceId: clean(payload.traceId),
        },
      );
    }

    if (normalizedPath === "/open-api/goods/product/publishOrEdit") {
      const info = asRecord(payload.info);
      if (!clean(info.spu_name ?? info.spuName)) {
        const shape = (value: unknown) =>
          value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
        const traceId = clean(payload.traceId);
        console.warn("SHEIN publishOrEdit missing SPU", {
          traceId: /^[a-zA-Z0-9_-]{1,128}$/.test(traceId) ? traceId : null,
          code,
          infoType: shape(payload.info),
          fields: ["spu_name", "spuName", "version", "skc_list", "skcList", "data", "errorList", "error_list"].filter(
            (key) => Object.hasOwn(info, key),
          ),
          dataType: shape(info.data),
        });
      }
    }

    return {
      info: payload.info as T,
      msg: clean(payload.msg),
      traceId: clean(payload.traceId),
      code,
    };
  }

  async function requestJsonEnvelope<T>(
    method: "GET" | "POST",
    apiPath: string,
    headers: Record<string, string>,
    body?: Record<string, unknown>,
  ): Promise<{ info: T; msg: string; traceId: string; code: string }> {
    const normalizedPath = normalizeApiPath(apiPath);
    const fetchFn = config.fetchImpl ?? fetch;
    const dispatcher = await resolveDispatcher();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      const init: Record<string, unknown> = {
        method,
        headers: {
          ...(method === "POST" ? { "Content-Type": "application/json;charset=UTF-8" } : {}),
          ...headers,
        },
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
        signal: controller.signal,
        ...(dispatcher ? { dispatcher } : {}),
      };
      response = await fetchFn(`${baseUrl}${normalizedPath}`, init as RequestInit);
    } catch (error) {
      throw new StoreRequestError(
        "shein_openapi_network_error",
        error instanceof Error ? error.message : "SHEIN OpenAPI request failed.",
        409,
        { apiPath: normalizedPath },
      );
    } finally {
      clearTimeout(timer);
    }

    const rawText = await response.text();
    return parseResponseEnvelope<T>(normalizedPath, response, rawText);
  }

  function signBusinessHeaders(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    extraHeaders: Record<string, string> = {},
  ): Record<string, string> {
    const signed = signSheinOpenApiRequest({
      id: credentials.openKeyId,
      secret: credentials.secretKey,
      apiPath,
      timestamp: String(now()),
      ...(randomKey ? { randomKey: randomKey() } : {}),
    });
    return {
      "x-lt-openKeyId": credentials.openKeyId,
      "x-lt-timestamp": signed.timestamp,
      "x-lt-signature": signed.signature,
      ...extraHeaders,
    };
  }

  async function postBusinessApiEnvelope<T = unknown>(
    credentials: SheinOpenApiStoreCredentials,
    apiPath: string,
    body: Record<string, unknown> = {},
    extraHeaders: Record<string, string> = {},
  ): Promise<{ info: T; msg: string; traceId: string; code: string }> {
    return await requestJsonEnvelope<T>(
      "POST",
      apiPath,
      signBusinessHeaders(credentials, apiPath, extraHeaders),
      body,
    );
  }

  return {
    baseUrl,
    authorizeBaseUrl,
    timeoutMs,
    now,
    getBusinessApi: async <T = unknown>(
      credentials: SheinOpenApiStoreCredentials,
      apiPath: string,
      extraHeaders: Record<string, string> = {},
    ): Promise<T> => {
      const res = await requestJsonEnvelope<T>(
        "GET",
        apiPath,
        signBusinessHeaders(credentials, apiPath, extraHeaders),
      );
      return res.info;
    },
    postBusinessApiEnvelope,
    postBusinessApi: async <T = unknown>(
      credentials: SheinOpenApiStoreCredentials,
      apiPath: string,
      body: Record<string, unknown> = {},
      extraHeaders: Record<string, string> = {},
    ): Promise<T> => {
      return (await postBusinessApiEnvelope<T>(credentials, apiPath, body, extraHeaders)).info;
    },
    postMultipartBusinessApi: async <T = unknown>(
      credentials: SheinOpenApiStoreCredentials,
      apiPath: string,
      formData: FormData,
      extraHeaders: Record<string, string> = {},
    ): Promise<T> => {
      const normalizedPath = normalizeApiPath(apiPath);
      const fetchFn = config.fetchImpl ?? fetch;
      const dispatcher = await resolveDispatcher();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(timeoutMs, 30_000));
      let response: Response;
      try {
        const init: Record<string, unknown> = {
          method: "POST",
          headers: signBusinessHeaders(credentials, normalizedPath, extraHeaders),
          body: formData,
          signal: controller.signal,
          ...(dispatcher ? { dispatcher } : {}),
        };
        response = await fetchFn(`${baseUrl}${normalizedPath}`, init as RequestInit);
      } catch (error) {
        throw new StoreRequestError(
          "shein_openapi_network_error",
          error instanceof Error ? error.message : "SHEIN OpenAPI multipart upload failed.",
          409,
          { apiPath: normalizedPath },
        );
      } finally {
        clearTimeout(timer);
      }
      const rawText = await response.text();
      return parseResponseEnvelope<T>(normalizedPath, response, rawText).info;
    },
    exchangeTempToken: async (tempToken) => {
      const token = tempToken.trim();
      if (!token) {
        throw new StoreRequestError("invalid_request", "tempToken is required.", 400);
      }
      const apiPath = "/open-api/auth/get-by-token";
      const signed = signSheinOpenApiRequest({
        id: config.appId,
        secret: config.appSecret,
        apiPath,
        timestamp: String(now()),
        ...(randomKey ? { randomKey: randomKey() } : {}),
      });
      const { info } = await requestJsonEnvelope<Record<string, unknown>>(
        "POST",
        apiPath,
        {
          "x-lt-appid": config.appId,
          "x-lt-timestamp": signed.timestamp,
          "x-lt-signature": signed.signature,
        },
        { tempToken: token },
      );
      const openKeyId = clean(info?.openKeyId);
      const encryptedSecretKey = clean(info?.secretKey);
      if (!openKeyId || !encryptedSecretKey) {
        throw new StoreRequestError(
          "shein_openapi_invalid_response",
          "SHEIN get-by-token response is missing openKeyId or secretKey.",
          409,
        );
      }
      let secretKey: string;
      try {
        secretKey = decryptSheinSecretKey(encryptedSecretKey, config.appSecret);
      } catch {
        throw new StoreRequestError(
          "shein_openapi_decrypt_failed",
          "Failed to decrypt SHEIN store secretKey with SHEIN_OPENAPI_APP_SECRET.",
          409,
        );
      }
      const supplierId = clean(info?.supplierId) || undefined;
      return {
        openKeyId,
        secretKey,
        ...(supplierId ? { supplierId } : {}),
        rawInfo: info ?? {},
      };
    },
  };
}
