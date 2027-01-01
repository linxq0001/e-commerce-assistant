import type { SchemaDatabase } from "../../db/schema-db.js";
import { chinaDay } from "./radar/shoe-market.js";

export async function migrateShoeReview(db: SchemaDatabase) {
  await db.exec(`
    ALTER TABLE auto_selection_candidates ADD COLUMN IF NOT EXISTS shoe_review_note TEXT;
    CREATE TABLE IF NOT EXISTS shoe_product_blocks (
      product_id TEXT PRIMARY KEY, reason TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shoe_daily_choices (
      run_id TEXT NOT NULL, style_key TEXT NOT NULL, chosen_at TEXT NOT NULL,
      PRIMARY KEY (run_id,style_key)
    );
    INSERT INTO shoe_daily_choices
    SELECT run_id, COALESCE(NULLIF(product_relation_id,''), lower(competitor_product_id)), updated_at
    FROM auto_selection_candidates WHERE category='women_shoes' AND review_status='promoted'
      AND promoted_selection_id IS NOT NULL AND rank_signal LIKE 'shoe:%'
    ON CONFLICT DO NOTHING;
  `);
}

export async function shoeDay(db: SchemaDatabase, now: Date) {
  const day = chinaDay(now);
  const row = await db.queryOne<{ target: number; selected: number; runId: string }>(
    `
    SELECT (items_json::jsonb->'boards'->>'target')::int AS target,
      items_json::jsonb->>'runId' AS "runId",
      (SELECT count(*)::int FROM shoe_daily_choices
       WHERE run_id=items_json::jsonb->>'runId'
       AND (chosen_at::timestamptz AT TIME ZONE 'Asia/Shanghai')::date=$2::date) AS selected
    FROM auto_selection_market_ranking_snapshots WHERE snapshot_id=$1 AND category='women_shoes'
  `,
    ["shoe-us:" + day, day],
  );
  return row
    ? { day, ...row, remaining: Math.max(0, row.target - row.selected) }
    : { day, target: null, selected: 0, remaining: null };
}
