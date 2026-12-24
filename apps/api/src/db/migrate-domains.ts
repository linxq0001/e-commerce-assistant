import pg from "pg";

export const DOMAIN_LIST = [
  "collection",
  "selection",
  "publishing",
  "store",
  "settlement",
  "maintenance",
  "logistics",
] as const;

export type MigrationDomain = (typeof DOMAIN_LIST)[number];

export interface DomainMigrationConfig {
  domain: MigrationDomain;
  sourceUrl: string;
  sourceSchema?: string;
  targetSchema?: string;
}

export interface TableVerifyResult {
  domain: MigrationDomain;
  table: string;
  sourceRows: number;
  targetRows: number;
  matched: boolean;
}

export interface SequenceVerifyResult {
  domain: MigrationDomain;
  sequence: string;
  sourceLastValue: string | null;
  targetLastValue: string | null;
  matched: boolean;
}

export interface MigrationReport {
  domains: MigrationDomain[];
  tablesCopied: number;
  rowsCopied: number;
  sequencesSynced: number;
  verification: {
    tables: TableVerifyResult[];
    sequences: SequenceVerifyResult[];
    ok: boolean;
  };
}

interface ColumnMeta {
  attname: string;
  formattedType: string;
  notNull: boolean;
  defaultExpr: string | null;
  identity: string;
  udtName: string;
  dataType: string;
}

interface SequenceMeta {
  sequencename: string;
  dataType: string;
  startValue: string;
  minValue: string;
  maxValue: string;
  incrementBy: string;
  cycle: boolean;
  cacheSize: string;
  lastValue: string | null;
  isCalled: boolean;
}

interface ConstraintMeta {
  conname: string;
  contype: string;
  definition: string;
}

export function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function rewriteSchemaRefs(expr: string, sourceSchema: string, targetSchema: string): string {
  const escapedSource = sourceSchema.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let rewritten = expr.replace(
    new RegExp(`(?:"${escapedSource}"|${escapedSource})\\.`, "g"),
    `${quoteIdent(targetSchema)}.`,
  );
  rewritten = rewritten.replace(
    /nextval\('([^'.]+)'::regclass\)/g,
    (_match, seqName: string) => `nextval('${targetSchema}.${seqName}'::regclass)`,
  );
  return rewritten;
}

function serializeCellValue(value: unknown, column: ColumnMeta): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (column.udtName === "json" || column.udtName === "jsonb") {
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  return value;
}

async function listTables(client: pg.PoolClient, schema: string): Promise<string[]> {
  const res = await client.query<{ tablename: string }>(
    `
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = $1
      ORDER BY tablename ASC
    `,
    [schema],
  );
  return res.rows.map((r) => r.tablename);
}

async function listSequences(client: pg.PoolClient, schema: string): Promise<SequenceMeta[]> {
  const res = await client.query<{
    sequencename: string;
    data_type: string;
    start_value: string;
    min_value: string;
    max_value: string;
    increment_by: string;
    cycle: boolean;
    cache_size: string;
    last_value: string | null;
  }>(
    `
      SELECT
        sequencename,
        data_type::text AS data_type,
        start_value::text AS start_value,
        min_value::text AS min_value,
        max_value::text AS max_value,
        increment_by::text AS increment_by,
        cycle,
        cache_size::text AS cache_size,
        last_value::text AS last_value
      FROM pg_sequences
      WHERE schemaname = $1
      ORDER BY sequencename ASC
    `,
    [schema],
  );

  const results: SequenceMeta[] = [];
  for (const row of res.rows) {
    const seqState = await client.query<{ last_value: string; is_called: boolean }>(
      `SELECT last_value::text AS last_value, is_called FROM ${quoteIdent(schema)}.${quoteIdent(row.sequencename)}`,
    );
    results.push({
      sequencename: row.sequencename,
      dataType: row.data_type,
      startValue: row.start_value,
      minValue: row.min_value,
      maxValue: row.max_value,
      incrementBy: row.increment_by,
      cycle: row.cycle,
      cacheSize: row.cache_size,
      lastValue: seqState.rows[0]?.last_value ?? row.last_value,
      isCalled: seqState.rows[0]?.is_called ?? false,
    });
  }
  return results;
}

async function getColumns(
  client: pg.PoolClient,
  schema: string,
  table: string,
): Promise<ColumnMeta[]> {
  const res = await client.query<{
    attname: string;
    formatted_type: string;
    attnotnull: boolean;
    default_expr: string | null;
    attidentity: string;
    udt_name: string;
    data_type: string;
  }>(
    `
      SELECT
        a.attname,
        format_type(a.atttypid, a.atttypmod) AS formatted_type,
        a.attnotnull,
        pg_get_expr(d.adbin, d.adrelid) AS default_expr,
        a.attidentity::text AS attidentity,
        isc.udt_name,
        isc.data_type
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      LEFT JOIN information_schema.columns isc
        ON isc.table_schema = n.nspname
        AND isc.table_name = c.relname
        AND isc.column_name = a.attname
      WHERE n.nspname = $1
        AND c.relname = $2
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum ASC
    `,
    [schema, table],
  );

  return res.rows.map((r) => ({
    attname: r.attname,
    formattedType: r.formatted_type,
    notNull: r.attnotnull,
    defaultExpr: r.default_expr,
    identity: r.attidentity,
    udtName: r.udt_name,
    dataType: r.data_type,
  }));
}

async function getConstraints(
  client: pg.PoolClient,
  schema: string,
  table: string,
): Promise<ConstraintMeta[]> {
  const res = await client.query<{
    conname: string;
    contype: string;
    definition: string;
  }>(
    `
      SELECT
        con.conname,
        con.contype::text AS contype,
        pg_get_constraintdef(con.oid, true) AS definition
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relname = $2
      ORDER BY
        CASE con.contype
          WHEN 'p' THEN 1
          WHEN 'u' THEN 2
          WHEN 'c' THEN 3
          WHEN 'f' THEN 4
          ELSE 5
        END,
        con.conname ASC
    `,
    [schema, table],
  );
  return res.rows;
}

async function getSecondaryIndexes(
  client: pg.PoolClient,
  schema: string,
  table: string,
): Promise<Array<{ indexname: string; indexdef: string }>> {
  const res = await client.query<{ indexname: string; indexdef: string }>(
    `
      SELECT i.indexname, i.indexdef
      FROM pg_indexes i
      WHERE i.schemaname = $1
        AND i.tablename = $2
        AND NOT EXISTS (
          SELECT 1
          FROM pg_constraint con
          JOIN pg_class c ON c.oid = con.conrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = i.schemaname
            AND c.relname = i.tablename
            AND con.conname = i.indexname
        )
      ORDER BY i.indexname ASC
    `,
    [schema, table],
  );
  return res.rows;
}

async function getFkDependencies(
  client: pg.PoolClient,
  schema: string,
): Promise<Map<string, Set<string>>> {
  const res = await client.query<{ child_table: string; parent_table: string }>(
    `
      SELECT DISTINCT
        child.relname AS child_table,
        parent.relname AS parent_table
      FROM pg_constraint con
      JOIN pg_class child ON child.oid = con.conrelid
      JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
      JOIN pg_class parent ON parent.oid = con.confrelid
      JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
      WHERE con.contype = 'f'
        AND child_ns.nspname = $1
        AND parent_ns.nspname = $1
        AND child.relname <> parent.relname
    `,
    [schema],
  );
  const deps = new Map<string, Set<string>>();
  for (const row of res.rows) {
    const existing = deps.get(row.child_table) ?? new Set<string>();
    existing.add(row.parent_table);
    deps.set(row.child_table, existing);
  }
  return deps;
}

function topoSortTables(tables: string[], deps: Map<string, Set<string>>): string[] {
  const remaining = new Set(tables);
  const ordered: string[] = [];

  while (remaining.size > 0) {
    const ready: string[] = [];
    for (const t of remaining) {
      const parentSet = deps.get(t);
      const hasUnmet = parentSet
        ? [...parentSet].some((parent) => remaining.has(parent))
        : false;
      if (!hasUnmet) {
        ready.push(t);
      }
    }
    if (ready.length === 0) {
      const next = remaining.values().next().value;
      if (next) {
        ordered.push(next);
        remaining.delete(next);
      }
    } else {
      ready.sort();
      for (const t of ready) {
        ordered.push(t);
        remaining.delete(t);
      }
    }
  }

  return ordered;
}

async function copyTableRows(
  sourceClient: pg.PoolClient,
  targetClient: pg.PoolClient,
  options: {
    sourceSchema: string;
    targetSchema: string;
    table: string;
    columns: ColumnMeta[];
    truncateTarget: boolean;
  },
): Promise<number> {
  const { sourceSchema, targetSchema, table, columns, truncateTarget } = options;
  if (columns.length === 0) return 0;

  if (truncateTarget) {
    await targetClient.query(
      `TRUNCATE TABLE ${quoteIdent(targetSchema)}.${quoteIdent(table)} RESTART IDENTITY CASCADE`,
    );
  }

  const colNames = columns.map((c) => quoteIdent(c.attname)).join(", ");
  const sourceRows = await sourceClient.query<Record<string, unknown>>(
    `SELECT ${colNames} FROM ${quoteIdent(sourceSchema)}.${quoteIdent(table)}`,
  );

  if (sourceRows.rows.length === 0) {
    return 0;
  }

  const batchSize = Math.max(1, Math.min(250, Math.floor(5000 / columns.length)));
  let copied = 0;

  for (let offset = 0; offset < sourceRows.rows.length; offset += batchSize) {
    const batch = sourceRows.rows.slice(offset, offset + batchSize);
    const values: unknown[] = [];
    const tuples: string[] = [];

    for (const row of batch) {
      const placeholders: string[] = [];
      for (const col of columns) {
        values.push(serializeCellValue(row[col.attname], col));
        placeholders.push(`$${values.length}`);
      }
      tuples.push(`(${placeholders.join(", ")})`);
    }

    const sql = `
      INSERT INTO ${quoteIdent(targetSchema)}.${quoteIdent(table)} (${colNames})
      OVERRIDING SYSTEM VALUE
      VALUES ${tuples.join(", ")}
      ON CONFLICT DO NOTHING
    `;
    const res = await targetClient.query(sql, values);
    copied += res.rowCount ?? batch.length;
  }

  return copied;
}

export async function migrateDomain(
  targetPool: pg.Pool,
  config: DomainMigrationConfig,
  options: { dryRun?: boolean; truncateTarget?: boolean } = {},
): Promise<{ tablesCopied: number; rowsCopied: number; sequencesSynced: number }> {
  const sourceSchema = config.sourceSchema ?? "public";
  const targetSchema = config.targetSchema ?? config.domain;
  const sourcePool = new pg.Pool({ connectionString: config.sourceUrl, max: 2 });

  const sourceClient = await sourcePool.connect();
  const targetClient = await targetPool.connect();

  try {
    const tables = await listTables(sourceClient, sourceSchema);
    const deps = await getFkDependencies(sourceClient, sourceSchema);
    const orderedTables = topoSortTables(tables, deps);
    const sequences = await listSequences(sourceClient, sourceSchema);

    if (options.dryRun) {
      return {
        tablesCopied: orderedTables.length,
        rowsCopied: 0,
        sequencesSynced: sequences.length,
      };
    }

    await targetClient.query("BEGIN");
    await targetClient.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(targetSchema)}`);

    for (const seq of sequences) {
      await targetClient.query(`
        CREATE SEQUENCE IF NOT EXISTS ${quoteIdent(targetSchema)}.${quoteIdent(seq.sequencename)}
          AS ${seq.dataType}
          INCREMENT BY ${seq.incrementBy}
          MINVALUE ${seq.minValue}
          MAXVALUE ${seq.maxValue}
          START WITH ${seq.startValue}
          CACHE ${seq.cacheSize}
          ${seq.cycle ? "CYCLE" : "NO CYCLE"}
      `);
    }

    const tableColumnsMap = new Map<string, ColumnMeta[]>();
    const fkList: Array<{ table: string; constraint: ConstraintMeta }> = [];
    const indexList: Array<{ table: string; indexname: string; indexdef: string }> = [];

    for (const table of orderedTables) {
      const columns = await getColumns(sourceClient, sourceSchema, table);
      tableColumnsMap.set(table, columns);
      const constraints = await getConstraints(sourceClient, sourceSchema, table);
      const secondaryIndexes = await getSecondaryIndexes(sourceClient, sourceSchema, table);

      const colDefs = columns.map((col) => {
        const parts = [quoteIdent(col.attname), col.formattedType];
        if (col.identity === "a") {
          parts.push("GENERATED ALWAYS AS IDENTITY");
        } else if (col.identity === "d") {
          parts.push("GENERATED BY DEFAULT AS IDENTITY");
        } else if (col.defaultExpr) {
          parts.push(`DEFAULT ${rewriteSchemaRefs(col.defaultExpr, sourceSchema, targetSchema)}`);
        }
        if (col.notNull) {
          parts.push("NOT NULL");
        }
        return parts.join(" ");
      });

      const nonFkConstraints = constraints.filter((c) => c.contype !== "f");
      for (const con of nonFkConstraints) {
        colDefs.push(`CONSTRAINT ${quoteIdent(con.conname)} ${con.definition}`);
      }

      await targetClient.query(`
        CREATE TABLE IF NOT EXISTS ${quoteIdent(targetSchema)}.${quoteIdent(table)} (
          ${colDefs.join(",\n          ")}
        )
      `);

      for (const con of constraints.filter((c) => c.contype === "f")) {
        fkList.push({ table, constraint: con });
      }
      for (const idx of secondaryIndexes) {
        indexList.push({ table, indexname: idx.indexname, indexdef: idx.indexdef });
      }
    }

    let rowsCopied = 0;
    for (const table of orderedTables) {
      const columns = tableColumnsMap.get(table) ?? [];
      rowsCopied += await copyTableRows(sourceClient, targetClient, {
        sourceSchema,
        targetSchema,
        table,
        columns,
        truncateTarget: options.truncateTarget ?? false,
      });
    }

    for (const { table, constraint } of fkList) {
      const rewrittenDef = rewriteSchemaRefs(
        constraint.definition,
        sourceSchema,
        targetSchema,
      ).replace(
        /REFERENCES (?!["a-zA-Z0-9_]+\.)([a-zA-Z_][a-zA-Z0-9_]*)\(/g,
        (_m, refTable: string) => `REFERENCES ${quoteIdent(targetSchema)}.${quoteIdent(refTable)}(`,
      );
      await targetClient.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint con
            JOIN pg_class c ON c.oid = con.conrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = '${targetSchema.replaceAll("'", "''")}'
              AND c.relname = '${table.replaceAll("'", "''")}'
              AND con.conname = '${constraint.conname.replaceAll("'", "''")}'
          ) THEN
            ALTER TABLE ${quoteIdent(targetSchema)}.${quoteIdent(table)}
              ADD CONSTRAINT ${quoteIdent(constraint.conname)} ${rewrittenDef};
          END IF;
        END $$;
      `);
    }

    for (const idx of indexList) {
      const rewrittenIdx = rewriteSchemaRefs(
        idx.indexdef,
        sourceSchema,
        targetSchema,
      ).replace(
        /^CREATE (UNIQUE )?INDEX /i,
        (_m, uniq: string | undefined) => `CREATE ${uniq ?? ""}INDEX IF NOT EXISTS `,
      );
      await targetClient.query(rewrittenIdx);
    }

    for (const seq of sequences) {
      if (seq.lastValue !== null) {
        await targetClient.query(
          `SELECT setval($1::regclass, $2::bigint, $3::boolean)`,
          [`${quoteIdent(targetSchema)}.${quoteIdent(seq.sequencename)}`, seq.lastValue, seq.isCalled],
        );
      }
    }

    await targetClient.query("COMMIT");
    return {
      tablesCopied: orderedTables.length,
      rowsCopied,
      sequencesSynced: sequences.length,
    };
  } catch (error) {
    await targetClient.query("ROLLBACK");
    throw error;
  } finally {
    sourceClient.release();
    targetClient.release();
    await sourcePool.end();
  }
}

export async function verifyDomainMigration(
  targetPool: pg.Pool,
  config: DomainMigrationConfig,
): Promise<{ tables: TableVerifyResult[]; sequences: SequenceVerifyResult[] }> {
  const sourceSchema = config.sourceSchema ?? "public";
  const targetSchema = config.targetSchema ?? config.domain;
  const sourcePool = new pg.Pool({ connectionString: config.sourceUrl, max: 2 });

  const sourceClient = await sourcePool.connect();
  const targetClient = await targetPool.connect();

  try {
    const tables = await listTables(sourceClient, sourceSchema);
    const tableResults: TableVerifyResult[] = [];

    for (const table of tables) {
      const sourceCountRes = await sourceClient.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM ${quoteIdent(sourceSchema)}.${quoteIdent(table)}`,
      );
      const targetExistsRes = await targetClient.query<{ exists: boolean }>(
        `
          SELECT EXISTS (
            SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tablename = $2
          ) AS exists
        `,
        [targetSchema, table],
      );
      let targetRows = -1;
      if (targetExistsRes.rows[0]?.exists) {
        const targetCountRes = await targetClient.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM ${quoteIdent(targetSchema)}.${quoteIdent(table)}`,
        );
        targetRows = Number(targetCountRes.rows[0]?.cnt ?? 0);
      }
      const sourceRows = Number(sourceCountRes.rows[0]?.cnt ?? 0);
      tableResults.push({
        domain: config.domain,
        table,
        sourceRows,
        targetRows,
        matched: sourceRows === targetRows,
      });
    }

    const sourceSeqs = await listSequences(sourceClient, sourceSchema);
    const seqResults: SequenceVerifyResult[] = [];
    for (const seq of sourceSeqs) {
      const targetState = await targetClient
        .query<{ last_value: string }>(
          `SELECT last_value::text AS last_value FROM ${quoteIdent(targetSchema)}.${quoteIdent(seq.sequencename)}`,
        )
        .catch(() => null);
      const targetLastValue = targetState?.rows[0]?.last_value ?? null;
      seqResults.push({
        domain: config.domain,
        sequence: seq.sequencename,
        sourceLastValue: seq.lastValue,
        targetLastValue,
        matched: seq.lastValue === targetLastValue,
      });
    }

    return { tables: tableResults, sequences: seqResults };
  } finally {
    sourceClient.release();
    targetClient.release();
    await sourcePool.end();
  }
}

export async function migrateAllDomains(
  targetUrl: string,
  configs: DomainMigrationConfig[],
  options: { dryRun?: boolean; truncateTarget?: boolean; verifyOnly?: boolean } = {},
): Promise<MigrationReport> {
  const targetPool = new pg.Pool({ connectionString: targetUrl, max: 4 });
  try {
    let tablesCopied = 0;
    let rowsCopied = 0;
    let sequencesSynced = 0;

    if (!options.verifyOnly) {
      for (const config of configs) {
        const res = await migrateDomain(targetPool, config, options);
        tablesCopied += res.tablesCopied;
        rowsCopied += res.rowsCopied;
        sequencesSynced += res.sequencesSynced;
      }
    }

    const allTables: TableVerifyResult[] = [];
    const allSeqs: SequenceVerifyResult[] = [];
    if (!options.dryRun) {
      for (const config of configs) {
        const verified = await verifyDomainMigration(targetPool, config);
        allTables.push(...verified.tables);
        allSeqs.push(...verified.sequences);
      }
    }

    const ok =
      allTables.every((t) => t.matched)
      && allSeqs.every((s) => s.matched);

    return {
      domains: configs.map((c) => c.domain),
      tablesCopied,
      rowsCopied,
      sequencesSynced,
      verification: {
        tables: allTables,
        sequences: allSeqs,
        ok,
      },
    };
  } finally {
    await targetPool.end();
  }
}
