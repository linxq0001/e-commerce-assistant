---
name: shein-market-analysis-collector
description: >-
  Use when the task is to collect or refresh SHEIN US Women Shoes rankings via
  a local Ziniao store browser and export CSVs into docs/operations/data/.
  By default, collect Popular Searches, Fast-Growing Searches, and Trending
  Products TOP 200 in the same run. SEO and draft copy generation use existing
  keyword data.
---

# SHEIN Market Analysis Collector (via Ziniao)

For **US · Women Shoes**, collect all three rankings in the same run by default:

- **Popular Searches TOP 200**
- **Fast-Growing Searches TOP 200**
- **Trending Products TOP 200**

If the request limits the scope to specific rankings, collect that subset.
Read `ziniao-store` and `ziniao-page` before invoking `ziniao-cli`.

## Steps

1. **Resolve & Open Target Store**:
   - Run `ziniao-cli store list` to get `storeId` and exact `storeName` (e.g. `鞋06`).
   - Open directly to the target URL using `--id` (NOT `--store-id`) and quote URLs containing `?`:
     ```bash
     ziniao-cli store open --id <storeId> --expected-name <storeName> \
       --url 'https://sso.geiwohuo.com/#/sbn/market-analysis?activity=MarketingSearchRank' \
       --request-timeout 120s
     ```
   - Use `activity=MarketingSearchRank` for the search rankings and `activity=MarketingGoodsRank` for Trending Products. In a default run, collect the search rankings first. If collecting only Trending Products, open that route directly. Use `ziniao-cli page list --store-id <storeId>` to identify the market-analysis `targetId` when opening or switching tabs.

2. **Verify the ranking and filters**.
   - Run steps 2–4 independently for each ranking. After switching rankings or routes, verify the active panel and read its selected filters again.
   - Confirm the tab is on `sso.geiwohuo.com/#/sbn/market-analysis` and signed in. Dismiss any ordinary popup blocking the controls, then wait for loading to finish.
   - Confirm the site is `US` from the page's site selector or an explicit site label. Switch the site when necessary. The store name alone is insufficient evidence.
   - Select the requested ranking, then open the category cascader (for example, `.soui-cascader-tag`). Match the exact visible label `Women Shoes` or `女士鞋子` within the correct parent path. Verify the selected category after the table reloads.
   - Set the requested statistics period. If no period was requested, use the active period shown by the page. Record the selected window and any displayed start and end dates. The collection date is separate from the statistics period.
   - Once all selections settle, record the visible site, ranking, category, and statistics period. If a value cannot be confirmed, skip that ranking's export and report the missing or mismatched value.

3. **Read the active ranking one page at a time**.
   - Scope the table and paginator to the selected ranking's visible panel. Hidden tables and paginators can remain in the DOM after a tab switch.
   - Use `100 / page` when available and return to page 1. Read the actual page size and the displayed total if available. Collect the first 200 entries, or the displayed total if it is smaller.
   - On each page, wait until the paginator shows the expected page, loading has ended, and the first rendered rank equals `(page - 1) × page size + 1`. At `100 / page`, page 2 must start at rank `101`. A page number change alone is insufficient. If the previous first rank persists or the wait times out, recheck the active panel and filters before retrying.
   - Read ranks from the table. Check each page's rank sequence before appending it, and collect only ranks within the requested range. Keep the capture separate from the existing CSV until validation succeeds.
   - For longer read-only `ziniao-cli page exec` checks, use `--stdin --timeout 90000 --request-timeout 90s` if the default timeout is too short. For Trending Products, read each keyword element separately to preserve multi-word phrases.

4. **Validate and export**.
   - Recheck site, ranking, selected category, and statistics period against the recorded values before writing. For each requested ranking, require the captured ranks to equal `1..N` in order, where `N` is `200` or the smaller displayed total. A repeated first page fails this check even if there are 200 rows. Flag an empty result, missing ranks, or duplicates and preserve the previous CSV if validation fails.
   - Write and read back each staged UTF-8 BOM CSV under `docs/operations/data/`. Confirm its parsed header, row count, and ordered rank sequence before replacing the corresponding CSV.
   - Popular Searches uses `shein-us-women-shoes-popular-searches.csv`. Fast-Growing Searches uses `shein-us-women-shoes-fast-growing-searches.csv`. Both use `rank,original_search_term,translation,category,search_popularity,search_growth_rate`.
   - Trending Products uses `shein-us-women-shoes-trending-products.csv` with `rank` and product-specific columns mapped from the visible table headers. Keep displayed keyword phrases separate within each product row.
   - Record the collection date, statistics period, ranking, and validated row count in the corresponding section of `docs/operations/shein-us-women-shoes-seo-playbook.md`. Summarize category highlights and flag trademark or promotional search terms before any SEO reuse.
