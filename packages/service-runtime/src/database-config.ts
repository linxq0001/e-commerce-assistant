import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LocalServiceDefinition, LocalWorkerOptions } from "./types.js";

export type DatabaseConnectionMode = "runtime" | "migrate";

export interface ResolvedPostgresSslConfig {
  rejectUnauthorized: boolean;
  ca?: string;
  checkServerIdentity?: () => undefined;
}

export interface ResolvedPostgresConnectionConfig {
  connectionString: string;
  sanitizedConnectionString: string;
  schema?: string;
  isTransactionPooler: boolean;
  isSessionPooler: boolean;
  isSharedDatabaseUrl: boolean;
  isTestDatabase: boolean;
  ssl?: ResolvedPostgresSslConfig;
  sourceEnv: string;
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * Normalizes a service name (e.g. "collection-service") into a valid
 * PostgreSQL schema identifier (e.g. "collection") for shared-database
 * deployments such as Supabase where all microservices share `postgres`.
 */
export function normalizeServiceSchemaName(serviceName: string): string {
  const shortName = serviceName
    .trim()
    .toLowerCase()
    .replace(/-service$/, "")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!shortName) {
    return "public";
  }
  return /^[0-9]/.test(shortName) ? `svc_${shortName}` : shortName;
}

export function buildTestSchemaName(serviceName: string, dataDir: string): string {
  const hash = createHash("sha256")
    .update(`${serviceName}:${resolve(dataDir)}`)
    .digest("hex")
    .slice(0, 20);
  return `t_${hash}`;
}

export function resolvePostgresConnectionConfig(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
  environment: NodeJS.ProcessEnv = process.env,
  mode: DatabaseConnectionMode = "runtime",
): ResolvedPostgresConnectionConfig {
  const serviceEnvPrefix = definition.serviceName.replace(/-/g, "_").toUpperCase();
  const serviceDatabaseEnv = `${serviceEnvPrefix}_DATABASE_URL`;
  const serviceDirectEnv = `${serviceEnvPrefix}_DIRECT_DATABASE_URL`;
  const serviceSchemaEnv = `${serviceEnvPrefix}_DATABASE_SCHEMA`;

  let connectionString: string | undefined;
  let sourceEnv = "options.databaseUrl";
  let isSharedDatabaseUrl = false;
  let isTestDatabase = false;

  if (options.databaseUrl?.trim()) {
    connectionString = options.databaseUrl.trim();
  } else if (mode === "migrate" && environment[serviceDirectEnv]?.trim()) {
    connectionString = environment[serviceDirectEnv]!.trim();
    sourceEnv = serviceDirectEnv;
  } else if (mode === "migrate" && environment.DIRECT_URL?.trim()) {
    connectionString = environment.DIRECT_URL.trim();
    sourceEnv = "DIRECT_URL";
    isSharedDatabaseUrl = true;
  } else if (environment[serviceDatabaseEnv]?.trim()) {
    connectionString = environment[serviceDatabaseEnv]!.trim();
    sourceEnv = serviceDatabaseEnv;
  } else if (environment.DATABASE_URL?.trim()) {
    connectionString = environment.DATABASE_URL.trim();
    sourceEnv = "DATABASE_URL";
    isSharedDatabaseUrl = true;
  } else if (environment.COMMERCE_TEST_POSTGRES_URL?.trim()) {
    connectionString = environment.COMMERCE_TEST_POSTGRES_URL.trim();
    sourceEnv = "COMMERCE_TEST_POSTGRES_URL";
    isTestDatabase = true;
  }

  if (!connectionString) {
    throw new Error(
      `Missing PostgreSQL connection string: set ${serviceDatabaseEnv}, DATABASE_URL${mode === "migrate" ? ", DIRECT_URL" : ""}, or pass options.databaseUrl.`,
    );
  }

  const parsed = parseConnectionUrl(connectionString);
  const isTransactionPooler = detectTransactionPooler(parsed);
  const isSessionPooler =
    parsed?.hostname.endsWith(".pooler.supabase.com") === true
    && parsed.port === "5432"
    && !isTransactionPooler;
  const ssl = resolveSslConfig(parsed, environment);
  const sanitizedConnectionString = stripUnsupportedQueryParams(connectionString, parsed);

  let schema: string | undefined;
  const explicitSchema = environment[serviceSchemaEnv]?.trim();
  if (isTestDatabase) {
    schema = buildTestSchemaName(definition.serviceName, options.dataDir);
  } else if (explicitSchema) {
    schema = validateSchemaIdentifier(explicitSchema, serviceSchemaEnv);
  } else if (
    isSharedDatabaseUrl
    || environment.DATABASE_SCHEMA_ISOLATION?.trim().toLowerCase() === "service"
  ) {
    schema = normalizeServiceSchemaName(definition.serviceName);
  }

  return {
    connectionString,
    sanitizedConnectionString,
    ...(schema ? { schema } : {}),
    isTransactionPooler,
    isSessionPooler,
    isSharedDatabaseUrl,
    isTestDatabase,
    ...(ssl ? { ssl } : {}),
    sourceEnv,
  };
}

function parseConnectionUrl(connectionString: string): URL | null {
  try {
    return new URL(connectionString);
  } catch {
    return null;
  }
}

function detectTransactionPooler(parsed: URL | null): boolean {
  if (!parsed) return false;
  const pgbouncer = parsed.searchParams.get("pgbouncer")?.trim().toLowerCase();
  if (pgbouncer === "true" || pgbouncer === "1") {
    return true;
  }
  if (parsed.port === "6543") {
    return true;
  }
  return parsed.hostname.endsWith(".pooler.supabase.com") && parsed.port !== "5432";
}

function resolveSslConfig(
  parsed: URL | null,
  environment: NodeJS.ProcessEnv,
): ResolvedPostgresSslConfig | undefined {
  const sslMode = (
    parsed?.searchParams.get("sslmode")
    ?? environment.PGSSLMODE
    ?? ""
  ).trim().toLowerCase();

  const rootCertPath = (
    parsed?.searchParams.get("sslrootcert")
    ?? environment.PGSSLROOTCERT
    ?? ""
  ).trim();
  const ca = rootCertPath ? readFileSync(resolve(rootCertPath), "utf8") : undefined;

  if (sslMode === "disable") {
    return undefined;
  }
  if (sslMode === "verify-full") {
    return { rejectUnauthorized: true, ...(ca ? { ca } : {}) };
  }
  if (sslMode === "verify-ca") {
    return {
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
      // PostgreSQL `verify-ca` validates the CA trust chain without requiring SAN/hostname matching.
      checkServerIdentity: () => undefined,
    };
  }
  if (sslMode === "require" || sslMode === "prefer" || sslMode === "no-verify") {
    return { rejectUnauthorized: false, ...(ca ? { ca } : {}) };
  }

  if (parsed && !LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
    if (
      parsed.hostname.endsWith(".supabase.co")
      || parsed.hostname.endsWith(".supabase.com")
    ) {
      return { rejectUnauthorized: false, ...(ca ? { ca } : {}) };
    }
    if (ca) {
      return { rejectUnauthorized: true, ca };
    }
  }

  return undefined;
}

function stripUnsupportedQueryParams(connectionString: string, parsed: URL | null): string {
  if (!parsed) return connectionString;
  const clone = new URL(parsed.toString());
  let changed = false;
  if (clone.searchParams.has("pgbouncer")) {
    clone.searchParams.delete("pgbouncer");
    changed = true;
  }
  if (clone.searchParams.has("sslrootcert")) {
    clone.searchParams.delete("sslrootcert");
    changed = true;
  }
  // When we pass an explicit `ssl` object to `pg.Pool`, `sslmode` in the URL
  // can override `rejectUnauthorized` in newer `pg-connection-string` versions.
  const sslMode = clone.searchParams.get("sslmode")?.trim().toLowerCase();
  if (
    sslMode === "require"
    || sslMode === "prefer"
    || sslMode === "no-verify"
    || sslMode === "verify-ca"
    || sslMode === "verify-full"
  ) {
    clone.searchParams.delete("sslmode");
    changed = true;
  }
  return changed ? clone.toString() : connectionString;
}

function validateSchemaIdentifier(value: string, envName: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
    throw new Error(
      `Invalid PostgreSQL schema identifier in ${envName}: "${value}". Use letters, numbers, and underscores only.`,
    );
  }
  return value;
}
