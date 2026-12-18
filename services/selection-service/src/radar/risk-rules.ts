import { randomUUID } from "node:crypto";
import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";

export type RiskRuleType =
  | "trademark_term"
  | "self_brand_term"
  | "design_patent_keyword"
  | "forbidden_material";

export interface RiskRuleRecord {
  id: string;
  strategyPackId: string | null;
  ruleType: RiskRuleType;
  pattern: string;
  matchMode: "exact" | "token" | "regex";
  severity: "block" | "warn";
  note: string | null;
  enabled: boolean;
  createdAt: string;
}

export interface RiskRuleMatch {
  ruleId: string;
  ruleType: RiskRuleType;
  pattern: string;
  severity: "block" | "warn";
  note: string | null;
}

export async function listRiskRules(
  database: AsyncDatabaseQueryable,
  strategyPackId?: string,
): Promise<RiskRuleRecord[]> {
  const rows = strategyPackId
    ? await database.query<Record<string, unknown>>(
      `
        SELECT id, strategy_pack_id AS "strategyPackId", rule_type AS "ruleType",
          pattern, match_mode AS "matchMode", severity, note, enabled, created_at AS "createdAt"
        FROM radar_risk_rules
        WHERE (strategy_pack_id IS NULL OR strategy_pack_id = $1)
        ORDER BY severity DESC, created_at DESC
      `,
      [strategyPackId],
    )
    : await database.query<Record<string, unknown>>(
      `
        SELECT id, strategy_pack_id AS "strategyPackId", rule_type AS "ruleType",
          pattern, match_mode AS "matchMode", severity, note, enabled, created_at AS "createdAt"
        FROM radar_risk_rules
        ORDER BY severity DESC, created_at DESC
      `,
    );

  return rows.map((row) => ({
    id: String(row.id),
    strategyPackId: row.strategyPackId ? String(row.strategyPackId) : null,
    ruleType: String(row.ruleType) as RiskRuleType,
    pattern: String(row.pattern),
    matchMode: String(row.matchMode) as RiskRuleRecord["matchMode"],
    severity: String(row.severity) as RiskRuleRecord["severity"],
    note: row.note ? String(row.note) : null,
    enabled: Boolean(row.enabled),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  }));
}

export async function createRiskRule(
  database: AsyncDatabaseQueryable,
  input: {
    strategyPackId?: string | null;
    ruleType: RiskRuleType;
    pattern: string;
    matchMode?: "exact" | "token" | "regex";
    severity?: "block" | "warn";
    note?: string | null;
  },
  now: Date = new Date(),
): Promise<RiskRuleRecord> {
  const id = randomUUID();
  const pattern = input.pattern.trim();
  const matchMode = input.matchMode ?? "token";
  const severity = input.severity ?? "block";
  const createdAt = now.toISOString();

  await database.execute(
    `
      INSERT INTO radar_risk_rules (
        id, strategy_pack_id, rule_type, pattern, match_mode, severity, note, enabled, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8)
    `,
    [id, input.strategyPackId ?? null, input.ruleType, pattern, matchMode, severity, input.note ?? null, createdAt],
  );

  return {
    id,
    strategyPackId: input.strategyPackId ?? null,
    ruleType: input.ruleType,
    pattern,
    matchMode,
    severity,
    note: input.note ?? null,
    enabled: true,
    createdAt,
  };
}

export async function deleteRiskRule(database: AsyncDatabaseQueryable, ruleId: string): Promise<boolean> {
  const result = await database.execute(`DELETE FROM radar_risk_rules WHERE id = $1`, [ruleId]);
  return result.rowCount > 0;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchRiskRules(text: string, rules: readonly RiskRuleRecord[]): RiskRuleMatch[] {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return [];
  const matches: RiskRuleMatch[] = [];

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const pattern = rule.pattern.trim();
    if (!pattern) continue;
    let matched = false;
    if (rule.matchMode === "exact") {
      matched = normalized === pattern.toLowerCase();
    } else if (rule.matchMode === "regex") {
      try {
        matched = new RegExp(pattern, "i").test(normalized);
      } catch {
        matched = false;
      }
    } else {
      const tokenRegex = new RegExp(`(^|[^a-z0-9])${escapeRegExp(pattern.toLowerCase())}($|[^a-z0-9])`, "i");
      matched = tokenRegex.test(normalized);
    }

    if (matched) {
      matches.push({
        ruleId: rule.id,
        ruleType: rule.ruleType,
        pattern: rule.pattern,
        severity: rule.severity,
        note: rule.note,
      });
    }
  }
  return matches;
}
