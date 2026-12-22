import { createHash } from "node:crypto";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
import { BUILTIN_STRATEGY_PACKS, type CategoryStrategyPack } from "./strategy-packs.js";

export async function migrateRadarSchema(database: AsyncServiceDatabase, now: Date = new Date()): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS radar_strategy_packs (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      market TEXT NOT NULL,
      category_code TEXT NOT NULL,
      config_json JSONB NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS radar_signal_snapshots (
      id TEXT PRIMARY KEY,
      strategy_pack_id TEXT NOT NULL REFERENCES radar_strategy_packs(id),
      source_type TEXT NOT NULL,
      source_label TEXT NOT NULL,
      observed_period TEXT,
      item_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS radar_signal_items (
      id TEXT PRIMARY KEY,
      snapshot_id TEXT NOT NULL REFERENCES radar_signal_snapshots(id) ON DELETE CASCADE,
      source_type TEXT NOT NULL,
      signal_kind TEXT NOT NULL,
      source_key TEXT NOT NULL,
      raw_term TEXT,
      normalized_term TEXT,
      category_path TEXT,
      rank INTEGER,
      search_volume_mid NUMERIC,
      growth_rate_pct NUMERIC,
      price_usd NUMERIC,
      cost_cny NUMERIC,
      image_url TEXT,
      detail_url TEXT,
      seasonality_12m_json JSONB,
      metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_radar_signal_items_norm_term ON radar_signal_items (normalized_term);
    CREATE INDEX IF NOT EXISTS idx_radar_signal_items_snapshot ON radar_signal_items (snapshot_id, rank);

    CREATE TABLE IF NOT EXISTS radar_opportunity_niches (
      id TEXT PRIMARY KEY,
      strategy_pack_id TEXT NOT NULL REFERENCES radar_strategy_packs(id),
      cluster_key TEXT NOT NULL,
      display_name TEXT NOT NULL,
      canonical_keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
      intent_clusters_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      visual_dna_signature JSONB NOT NULL DEFAULT '{}'::jsonb,
      lifecycle_stage TEXT NOT NULL,
      weighted_search_volume NUMERIC,
      top_competitor_coverage_pct NUMERIC,
      blue_ocean_gap_score NUMERIC NOT NULL DEFAULT 0,
      demand_index NUMERIC NOT NULL DEFAULT 0,
      momentum_index NUMERIC NOT NULL DEFAULT 0,
      external_convergence_score NUMERIC NOT NULL DEFAULT 0,
      seasonality_stability_score NUMERIC,
      competition_saturation NUMERIC,
      niche_opportunity_score NUMERIC NOT NULL DEFAULT 0,
      data_completeness_ratio NUMERIC NOT NULL DEFAULT 0,
      missing_fields_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      risk_status TEXT NOT NULL DEFAULT 'clear',
      risk_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
      source_signal_count INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (strategy_pack_id, cluster_key)
    );

    CREATE TABLE IF NOT EXISTS radar_visual_dna_cache (
      image_key TEXT PRIMARY KEY,
      strategy_pack_id TEXT NOT NULL REFERENCES radar_strategy_packs(id),
      image_url TEXT NOT NULL,
      visual_dna_json JSONB NOT NULL,
      ip_risk_level TEXT NOT NULL DEFAULT 'none',
      ip_risk_evidence TEXT,
      model_name TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS radar_visual_combo_trends (
      id TEXT PRIMARY KEY,
      strategy_pack_id TEXT NOT NULL REFERENCES radar_strategy_packs(id),
      week_start DATE NOT NULL,
      combo_key TEXT NOT NULL,
      combo_labels_json JSONB NOT NULL,
      combo_arity INTEGER NOT NULL,
      item_count INTEGER NOT NULL,
      prev_week_item_count INTEGER NOT NULL DEFAULT 0,
      wow_slope_pct NUMERIC,
      avg_price_usd NUMERIC,
      sample_image_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (strategy_pack_id, week_start, combo_key)
    );
    CREATE INDEX IF NOT EXISTS idx_radar_visual_combo_slope ON radar_visual_combo_trends (strategy_pack_id, week_start DESC, wow_slope_pct DESC);

    CREATE TABLE IF NOT EXISTS radar_supplier_watchlist (
      id TEXT PRIMARY KEY,
      strategy_pack_id TEXT NOT NULL REFERENCES radar_strategy_packs(id),
      supplier_name TEXT NOT NULL,
      supplier_url TEXT NOT NULL,
      supplier_platform TEXT NOT NULL DEFAULT '1688',
      reliability_tier TEXT NOT NULL DEFAULT 'standard',
      avg_ship_hours INTEGER,
      repeat_buyer_rate NUMERIC,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      last_scanned_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS radar_candidates (
      id TEXT PRIMARY KEY,
      strategy_pack_id TEXT NOT NULL REFERENCES radar_strategy_packs(id),
      niche_id TEXT REFERENCES radar_opportunity_niches(id) ON DELETE SET NULL,
      engine_origin TEXT NOT NULL,
      cluster_dedupe_key TEXT NOT NULL,
      title TEXT NOT NULL,
      primary_image_url TEXT,
      primary_image_hash TEXT,
      visual_dna_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      matched_combo_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
      in_store_duplicate_status TEXT NOT NULL DEFAULT 'none',
      in_store_duplicate_ref_id TEXT,
      benchmark_platform TEXT,
      benchmark_product_url TEXT,
      benchmark_price_usd NUMERIC,
      benchmark_rating NUMERIC,
      benchmark_review_count INTEGER,
      similar_competitor_count INTEGER,
      gate_status TEXT NOT NULL,
      gate_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
      data_completeness_ratio NUMERIC NOT NULL DEFAULT 0,
      missing_fields_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      verdict TEXT NOT NULL,
      opportunity_score NUMERIC NOT NULL DEFAULT 0,
      opportunity_raw_ratio NUMERIC,
      score_breakdown_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      profit_simulation_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      review_status TEXT NOT NULL DEFAULT 'pending',
      reject_reason_code TEXT,
      reject_note TEXT,
      promoted_selection_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_radar_candidates_queue
      ON radar_candidates (strategy_pack_id, gate_status, verdict, review_status, opportunity_score DESC);

    CREATE TABLE IF NOT EXISTS radar_candidate_suppliers (
      id TEXT PRIMARY KEY,
      candidate_id TEXT NOT NULL REFERENCES radar_candidates(id) ON DELETE CASCADE,
      supplier_platform TEXT NOT NULL DEFAULT '1688',
      offer_id TEXT NOT NULL,
      offer_url TEXT NOT NULL,
      supplier_name TEXT,
      unit_cost_cny NUMERIC NOT NULL,
      domestic_freight_cny NUMERIC,
      moq INTEGER,
      repeat_buyer_rate NUMERIC,
      ship_within_hours INTEGER,
      visual_similarity NUMERIC,
      available_sizes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      us_size_coverage_ratio NUMERIC,
      weight_grams INTEGER,
      dimensions_cm_json JSONB,
      supply_resilience_score NUMERIC NOT NULL DEFAULT 0,
      is_primary BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_radar_candidate_suppliers_candidate
      ON radar_candidate_suppliers (candidate_id, is_primary DESC, supply_resilience_score DESC);

    CREATE TABLE IF NOT EXISTS radar_candidate_voc (
      candidate_id TEXT PRIMARY KEY REFERENCES radar_candidates(id) ON DELETE CASCADE,
      sampled_competitor_count INTEGER NOT NULL DEFAULT 0,
      sampled_review_count INTEGER NOT NULL DEFAULT 0,
      negative_review_count INTEGER NOT NULL DEFAULT 0,
      category_common_complaints JSONB NOT NULL DEFAULT '[]'::jsonb,
      competitor_unique_weaknesses JSONB NOT NULL DEFAULT '[]'::jsonb,
      must_have_selling_points JSONB NOT NULL DEFAULT '[]'::jsonb,
      return_drivers JSONB NOT NULL DEFAULT '[]'::jsonb,
      micro_innovation_tips JSONB NOT NULL DEFAULT '[]'::jsonb,
      listing_copy_hints JSONB NOT NULL DEFAULT '[]'::jsonb,
      generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS radar_competitor_snapshots (
      id TEXT PRIMARY KEY,
      candidate_id TEXT NOT NULL REFERENCES radar_candidates(id) ON DELETE CASCADE,
      observed_date DATE NOT NULL,
      price_usd NUMERIC,
      rating NUMERIC,
      review_count INTEGER,
      negative_review_rate_pct NUMERIC,
      new_negative_topics_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      window_signal TEXT NOT NULL DEFAULT 'stable',
      window_signal_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (candidate_id, observed_date)
    );

    CREATE TABLE IF NOT EXISTS radar_risk_rules (
      id TEXT PRIMARY KEY,
      strategy_pack_id TEXT REFERENCES radar_strategy_packs(id) ON DELETE CASCADE,
      rule_type TEXT NOT NULL,
      pattern TEXT NOT NULL,
      match_mode TEXT NOT NULL DEFAULT 'token',
      severity TEXT NOT NULL DEFAULT 'block',
      note TEXT,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS radar_calibration_proposals (
      id TEXT PRIMARY KEY,
      strategy_pack_id TEXT NOT NULL REFERENCES radar_strategy_packs(id),
      period_start DATE NOT NULL,
      period_end DATE NOT NULL,
      sample_selection_count INTEGER NOT NULL,
      performance_summary_json JSONB NOT NULL,
      current_weights_json JSONB NOT NULL,
      proposed_weights_json JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      applied_at TIMESTAMPTZ
    );

    ALTER TABLE radar_opportunity_niches ADD COLUMN IF NOT EXISTS delta_status TEXT NOT NULL DEFAULT 'steady';
    ALTER TABLE radar_opportunity_niches ADD COLUMN IF NOT EXISTS prev_opportunity_score NUMERIC;
    ALTER TABLE radar_opportunity_niches ADD COLUMN IF NOT EXISTS last_dispatched_at TIMESTAMPTZ;
  `);

  const timestamp = now.toISOString();
  for (const pack of BUILTIN_STRATEGY_PACKS) {
    await database.execute(
      `
        INSERT INTO radar_strategy_packs (id, platform, market, category_code, config_json, version, updated_at)
        VALUES ($1, $2, $3, $4, $5::jsonb, 1, $6)
        ON CONFLICT (id) DO NOTHING
      `,
      [pack.id, pack.platform, pack.market, pack.categoryCode, JSON.stringify(pack), timestamp],
    );
    for (const term of pack.defaultIpBlocklist) {
      const ruleId = `seed-ip-${pack.id}-${createHash("sha256").update(term).digest("hex").slice(0, 12)}`;
      const isSelfBrand = ["cuccoo", "dazy", "motf", "romwe", "emery rose"].includes(term.toLowerCase());
      await database.execute(
        `
          INSERT INTO radar_risk_rules (
            id, strategy_pack_id, rule_type, pattern, match_mode, severity, note, enabled, created_at
          ) VALUES ($1, $2, $3, $4, 'token', 'block', $5, TRUE, $6)
          ON CONFLICT (id) DO NOTHING
        `,
        [
          ruleId,
          pack.id,
          isSelfBrand ? "self_brand_term" : "trademark_term",
          term,
          isSelfBrand ? "平台自营/强垄断品牌词" : "内置高频商标/侵权词",
          timestamp,
        ],
      );
    }
  }
}

export async function readStrategyPack(
  database: AsyncDatabaseQueryable,
  packId: string,
): Promise<CategoryStrategyPack | undefined> {
  const row = await database.queryOne<{ configJson: CategoryStrategyPack }>(
    `SELECT config_json AS "configJson" FROM radar_strategy_packs WHERE id = $1`,
    [packId],
  );
  if (!row?.configJson) return undefined;
  return hydrateStrategyPackDefaults(row.configJson);
}

export async function readStrategyPackByCategoryCode(
  database: AsyncDatabaseQueryable,
  categoryCode: string,
): Promise<CategoryStrategyPack | undefined> {
  const row = await database.queryOne<{ configJson: CategoryStrategyPack }>(
    `SELECT config_json AS "configJson" FROM radar_strategy_packs WHERE category_code = $1 ORDER BY updated_at DESC LIMIT 1`,
    [categoryCode],
  );
  if (!row?.configJson) return undefined;
  return hydrateStrategyPackDefaults(row.configJson);
}

export async function listStrategyPacks(database: AsyncDatabaseQueryable): Promise<Array<{
  id: string;
  version: number;
  updatedAt: string;
  config: CategoryStrategyPack;
}>> {
  const rows = await database.query<{
    id: string;
    version: number;
    updatedAt: Date | string;
    configJson: CategoryStrategyPack;
  }>(
    `SELECT id, version, updated_at AS "updatedAt", config_json AS "configJson" FROM radar_strategy_packs ORDER BY id`,
  );
  return rows.map((row) => ({
    id: row.id,
    version: Number(row.version),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    config: hydrateStrategyPackDefaults(row.configJson),
  }));
}

function hydrateStrategyPackDefaults(pack: CategoryStrategyPack): CategoryStrategyPack {
  const builtin = BUILTIN_STRATEGY_PACKS.find((p) => p.id === pack.id);
  if (!builtin) return pack;
  const { categoryScope, coreSizeTemplate, weightRules, defaultWeightKg, offSeasonRules } = builtin;
  return {
    ...(categoryScope ? { categoryScope } : {}),
    ...(coreSizeTemplate !== undefined ? { coreSizeTemplate } : {}),
    ...(weightRules ? { weightRules } : {}),
    ...(defaultWeightKg !== undefined ? { defaultWeightKg } : {}),
    ...(offSeasonRules ? { offSeasonRules } : {}),
    ...pack,
  };
}
