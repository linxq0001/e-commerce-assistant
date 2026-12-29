-- PostgreSQL 18 · selection 库 · 可重复读，只读汇总。重跑时可能包含新增或已修改的数据。
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

-- 01 按任务创建时间编号。避免用日志汇总数代替当前候选状态
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT i, r.created_at, r.category, status, k->>'maxCompetitors' cap,
 k->>'minReviewCount' min_reviews, k->>'maxReviewCount' max_reviews, k->>'maxPriceUsd' max_price,
 count(c.run_id) n, count(*) FILTER (WHERE passed) pass, count(a) scored, count(sourcing_error) errors,
 count(*) FILTER (WHERE passed AND a IS NULL AND sourcing_error IS NULL) waiting,
 sum(recommended) rec, p->>'recommendedCount' rec_log, count(*) FILTER (WHERE won) promoted, count(*) FILTER (WHERE lost) rejected
FROM r LEFT JOIN c USING(run_id) GROUP BY i,r.created_at,r.category,status,k,p ORDER BY i;

-- 02 统计样本，注意重复商品、首次失败原因和未评分记录
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT category, count(*) n,count(DISTINCT competitor_product_id) ids, count(DISTINCT grp) spu,
 count(*) FILTER (WHERE passed) pass, count(DISTINCT competitor_product_id) FILTER (WHERE passed) pass_ids,
 count(a) scored, sum(recommended) rec, count(competitor_sales_count) sales, count(competitor_listed_at) listed,
 count(image_dhash) hashes, count(*) FILTER (WHERE passed AND image_dhash IS NULL) passed_no_hash,
 count(sourcing_error) err, count(*) FILTER (WHERE passed AND a IS NULL AND sourcing_error IS NULL) waiting,
 count(*) FILTER (WHERE a IS NOT NULL AND sourcing_error IS NOT NULL) both
FROM c GROUP BY category;

-- 03 初筛首因。低于价格下限和高于上限分别统计
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT c.category,split_part(filter_reason,':',1) reason,count(*) n,
 count(*) FILTER (WHERE competitor_price_usd < (k->>'minPriceUsd')::numeric) low,
 count(*) FILTER (WHERE competitor_price_usd > (k->>'maxPriceUsd')::numeric) high
FROM c JOIN r USING(run_id) WHERE NOT passed GROUP BY 1,2 ORDER BY 1,3 DESC;

-- 04 入口统计。非频道源合并为关键词等
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT category,CASE WHEN source_keyword LIKE 'channel:%' THEN source_keyword ELSE 'other' END src,
 count(*) n,count(*) FILTER (WHERE passed) pass,count(a) scored,sum(recommended) rec,
 count(*) FILTER (WHERE won) promoted, count(*) FILTER (WHERE filter_reason LIKE 'no_traction%') no_traction,
 count(*) FILTER (WHERE filter_reason LIKE 'no_traction%' AND competitor_review_count=0) no_traction_zero_reviews
FROM c GROUP BY 1,2 ORDER BY 1,2;

-- 05 硬性条件组合。不同原因不能直接相加
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT category,gates,count(*) n,count(*) FILTER (WHERE ai_score>=60) at_least_60,
 sum(recommended) rec,count(*) FILTER (WHERE won) promoted
FROM c WHERE a IS NOT NULL GROUP BY 1,2 ORDER BY 1,3 DESC;

-- 06 视觉结果和敏感性。减去 15 分只用于演示，不等于修正后预测
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT category,a#>>'{vlm,status}' status, a#>>'{vlm,error}' err,count(*) n,sum(recommended) rec,
 count(*) FILTER (WHERE a#>>'{dimensions,vlm}'='15') v15,
 count(*) FILTER (WHERE rec AND ai_score-(a#>>'{dimensions,vlm}')::int<60) falls_below,
 count(*) FILTER (WHERE rec AND net<0) negative_net,
 count(*) FILTER (WHERE rec AND cells=0) no_profitable_scenario
FROM c WHERE a IS NOT NULL GROUP BY 1,2,3 ORDER BY 1,2;

-- 07 人工结果。按同批次同款去重，保留没有评分的拒绝
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT category,review_status,rejection_reason,recommended,count(*) n,
 count(DISTINCT (run_id,grp)) run_groups, count(DISTINCT grp) groups,count(a) scored,
 count(*) FILTER (WHERE net<0) negative_net,count(*) FILTER (WHERE cells=0) zero_cells,
 count(*) FILTER (WHERE gates ? 'GATE_MARGIN') margin_gate,
 count(*) FILTER (WHERE gates='[]' AND ai_score<60) low_score
FROM c WHERE passed GROUP BY 1,2,3,4 ORDER BY 1,2,3,4;

-- 08 估算和尺码证据。命中 0 不能解释成断码
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT category,shoe_type, array_agg(DISTINCT weight_kg) weights, count(*) n, sum(recommended) rec,
 sum(weight_estimated) w, sum(shipping_estimated) s, count(*) FILTER (WHERE moq IS NULL) unknown_moq,
 count(*) FILTER (WHERE rec AND weight_estimated=1) rec_w, count(*) FILTER (WHERE rec AND shipping_estimated=1) rec_s,
 count(*) FILTER (WHERE rec AND covered=0) no_coverage_rec,
 count(*) FILTER (WHERE rec AND covered=0 AND sizes=0) no_sizes_rec,
 count(*) FILTER (WHERE won) promoted
FROM c WHERE a IS NOT NULL GROUP BY 1,2 ORDER BY 1,4 DESC;

-- 09 两个简单的压力情景，成本、货代及其他参数保持不变
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT category,count(*) FILTER (WHERE rec AND competitor_price_usd<29) rec_subsidy,
 count(*) FILTER (WHERE rec AND cost>competitor_price_usd*6.6*0.8) below_margin_no_subsidy,
 count(*) FILTER (WHERE rec AND weight_estimated=1 AND cost+7.5>revenue*0.8) below_margin_add_100g,
 count(*) FILTER (WHERE (a->>'stressedMargin10Pct')::numeric > margin) stress_higher,
 count(*) FILTER (WHERE rec AND (a->>'stressedMargin10Pct')::numeric > margin) rec_stress_higher,
 count(*) FILTER (WHERE rec AND net<0 AND competitor_price_usd<29) neg_low,
 count(*) FILTER (WHERE rec AND net<0 AND competitor_price_usd>=29) neg_high
FROM c WHERE a IS NOT NULL GROUP BY 1;

-- 10 价格和毛利门槛的底层原因
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT category,e#>'{recommendation,failedChecks}' checks,count(*) n,count(*) FILTER (WHERE won) promoted
FROM c WHERE e IS NOT NULL GROUP BY 1,2 ORDER BY 1,3 DESC;

-- 11 潜在类目误拦截。字符串匹配仅供复核
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT count(*) n,count(DISTINCT competitor_product_id) ids,
 count(*) FILTER (WHERE competitor_title ~* 'dress (shoes?|boots?|sandals?|pumps?|heels?)') phrases,
 count(*) FILTER (WHERE competitor_title ~* '(heel|shoe|sandal|boot|pump|loafer)') shoe_titles
FROM c WHERE category='women_shoes' AND filter_reason IN ('wrong_category:excluded:dress','wrong_category:excluded:dresses');

-- 12 仅列出配置是否存在，不输出店铺或凭据信息
SELECT category_code,config_json::jsonb ? 'coreSizeTemplate' has_sizes,config_json::jsonb ? 'weightRules' has_weights,
 config_json::jsonb ? 'offSeasonRules' has_seasons,config_json::jsonb->'requiredUsSizes' sizes,
 config_json::jsonb->'defaultMarketingDiscountRate' discount,config_json::jsonb->'returnBufferRate' returns,
 config_json::jsonb->'platformCommissionRate' commission FROM radar_strategy_packs;

-- 13 各批次尺码样本和字段可用性
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT i,c.category,core_size_coverage_json::jsonb->>'total' template_count,count(*) n,
 count(*) FILTER (WHERE sizes=0) empty_sizes,count(*) FILTER (WHERE covered=0) no_match,
 count(*) FILTER (WHERE gates ? 'GATE_SIZE_GAP') size_gate
FROM c JOIN r USING(run_id) WHERE a IS NOT NULL GROUP BY 1,2,3 ORDER BY 1;

-- 14 供核对的匿名成本样例
WITH c AS (
 SELECT *, filter_status='passed' passed, review_status='promoted' won, review_status='rejected' lost,
  recommended=1 rec, a->'gateFailures' gates, (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
  (a#>>'{profitSandbox,profitableCells3x3}')::int cells, (e#>>'{calculations,totalCostCny}')::numeric cost,
  (e#>>'{calculations,competitorRevenueCny}')::numeric revenue, (e#>>'{calculations,competitorMargin}')::numeric margin,
  (core_size_coverage_json::jsonb->>'covered')::int covered,
  jsonb_array_length(supplier_matches_json::jsonb->selected_supplier_index->'availableSizes') sizes
 FROM (SELECT *, ai_score_detail_json::jsonb a, evaluation_json::jsonb e,
  coalesce(nullif(product_relation_id,''),competitor_product_id) grp FROM auto_selection_candidates) base
), r AS (
 SELECT *,config_json::jsonb k,progress_json::jsonb p,row_number() OVER(ORDER BY created_at,run_id) i
 FROM auto_selection_runs
)
SELECT DISTINCT category,competitor_price_usd,cost,revenue,margin,net,cells FROM c WHERE rec AND cost=120.65 AND round(competitor_price_usd::numeric,2)=20.95;

-- 15 复核用的推荐记录，不含店铺信息
WITH r AS (SELECT run_id,row_number() over(order by created_at,run_id) i FROM auto_selection_runs),
c AS (SELECT *,ai_score_detail_json::jsonb a,evaluation_json::jsonb e FROM auto_selection_candidates WHERE recommended=1)
SELECT i,c.category,competitor_product_id,review_status,round(competitor_price_usd::numeric,2) usd,
 ai_score,round(100*(e#>>'{calculations,competitorMargin}')::numeric,1) margin,
 (a#>>'{profitSandbox,returnAdjustedNetProfitUsd}')::numeric net,
 (a#>>'{profitSandbox,profitableCells3x3}')::int cells,weight_estimated,shipping_estimated,
 (core_size_coverage_json::jsonb->>'covered')::int covered, (core_size_coverage_json::jsonb->>'total')::int total,
 round(weight_kg::numeric,3) kg
FROM c JOIN r USING(run_id) ORDER BY (review_status='pending') DESC,net,i,competitor_product_id;

-- 16 报告使用的两份货代报价
SELECT name,international_freight_cny_per_kg,packing_fee_cny,operation_fee_cny,last_mile_fee_cny,updated_at
FROM forwarders WHERE enabled=1 AND name IN ('云途','零界限');
-- 17 按本次快照参数独立核算云途情景。仅适用于本报告两类、原费率和同一组策略。
-- 汇率 6.6，选品价低于 29 加补贴，利润模拟对 85 折后不低于 29 的情景加补贴。
-- 优先用评估输入内的价格与重量，避免 real 列的精度差。压价使用正数的 JS 两位小数舍入近似。
WITH f AS (
 SELECT international_freight_cny_per_kg::numeric kg, (packing_fee_cny+operation_fee_cny+last_mile_fee_cny)::numeric fee
 FROM forwarders WHERE enabled=1 AND name='云途'
), src AS (
 SELECT category,review_status,recommended,ai_score,evaluation_json::jsonb->'input' x,ai_score_detail_json::jsonb a
 FROM auto_selection_candidates WHERE ai_score IS NOT NULL AND category IN ('women_apparel','women_shoes')
), prices AS (
 SELECT *, (x->>'competitorPriceUsd')::numeric price, (x->>'weightKg')::numeric w,
 (x->>'supplierPriceCny')::numeric buy,(x->>'shippingCostCny')::numeric domestic,
 CASE category WHEN 'women_shoes' THEN 0.15 ELSE 0.18 END returns,
 (a->>'stressedMargin10Pct')::numeric old_stress
 FROM src
), calc AS (
 SELECT *,greatest(1,round(0.9*price,2)) discounted,buy+domestic+fee+w*kg cost FROM prices CROSS JOIN f
), margins AS (
 SELECT *,1-cost/(6.6*price+CASE WHEN price<29 THEN 21 ELSE 0 END) gross,
 round(1-cost/(6.6*discounted+CASE WHEN discounted<29 THEN 21 ELSE 0 END),6) stress,
 round(price*0.85*0.9*(1-returns)+CASE WHEN price*0.85>=29 THEN 21/6.6 ELSE 0 END,2)-round(cost/6.6,2) net
 FROM calc
), scores AS (
 SELECT *,ai_score
   -CASE WHEN old_stress>=0.35 THEN 18 WHEN old_stress>=0.25 THEN 14 WHEN old_stress>=0.18 THEN 10 WHEN old_stress>=0.15 THEN 6 ELSE 2 END
   +CASE WHEN stress>=0.35 THEN 18 WHEN stress>=0.25 THEN 14 WHEN stress>=0.18 THEN 10 WHEN stress>=0.15 THEN 6 ELSE 2 END score
 FROM margins
), decisions AS (
 SELECT *, gross>=0.20 AND stress>=0.15 AND w BETWEEN 0.05 AND 0.8
   AND buy<=CASE WHEN category='women_shoes' THEN 50 ELSE 60 END AND score>=60
   AND (a->'gateFailures')-'GATE_MARGIN'-'GATE_PRICE_RESILIENCE'='[]'::jsonb AS pass
 FROM scores
)
SELECT category,count(*) scored,sum(recommended) historical,
 count(*) FILTER (WHERE pass) yuntu_pass,
 count(*) FILTER (WHERE pass AND net<0) yuntu_negative,
 count(*) FILTER (WHERE pass AND net>0) yuntu_positive,
 count(*) FILTER (WHERE pass AND net>0 AND review_status='pending') positive_pending,
 count(*) FILTER (WHERE recommended=1 AND NOT pass) removed,
 count(*) FILTER (WHERE recommended=0 AND pass) added
FROM decisions GROUP BY 1 ORDER BY 1;
ROLLBACK;
