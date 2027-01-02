"use client";

import type { AutoSelectionWorkspaceState } from "./use-auto-selection-workspace";

export function ShoeBoards({ state }: { state: AutoSelectionWorkspaceState }) {
  const { boards, setBoards, marketMode, setMarketMode } = state;
  return (
    <div className="space-y-2 text-xs">
      <label className="flex gap-2 font-medium">
        <input type="checkbox" checked={marketMode} onChange={(e) => setMarketMode(e.target.checked)} />
        美国站女鞋三榜联动
      </label>
      {marketMode && (
        <>
          <p>
            逐榜确认 US · Women Shoes 和统计日期。上传完整 1–200 名，不足 200
            时填写实际总数。按北京时间每天锁定首份有效快照，所有店铺共用同一批次。
          </p>
          <div className="flex flex-wrap gap-3">
            <label>
              来源店铺{" "}
              <input
                className="border p-1"
                value={boards.store}
                placeholder="鞋01"
                onChange={(e) => setBoards({ ...boards, store: e.target.value })}
              />
            </label>
            <label>
              每日目标{" "}
              <input
                className="w-16 border p-1"
                type="number"
                min={10}
                max={20}
                value={boards.target}
                onChange={(e) => setBoards({ ...boards, target: Number(e.target.value) })}
              />
            </label>
            <span>每鞋型最多 4 款 · 不开启定时任务 · 人工确认入选</span>
          </div>
          {(["products", "popular", "rising"] as const).map((key, i) => {
            const label = ["商品榜", "人气榜", "增速榜"][i];
            const update = (patch: Partial<typeof boards.products>) =>
              setBoards((old) => ({ ...old, [key]: { ...old[key], ...patch } }));
            return (
              <div key={key} className="flex flex-wrap items-center gap-2">
                <strong>{label}</strong>
                <input
                  type="date"
                  aria-label={label + "开始"}
                  value={boards[key].start}
                  onChange={(e) => update({ start: e.target.value })}
                />
                至{" "}
                <input
                  type="date"
                  aria-label={label + "结束"}
                  value={boards[key].end}
                  onChange={(e) => update({ end: e.target.value })}
                />
                <label>
                  总数{" "}
                  <input
                    className="w-16 border"
                    type="number"
                    aria-label={label + "总数"}
                    min={1}
                    value={boards[key].total}
                    onChange={(e) => update({ total: Number(e.target.value) })}
                  />
                </label>
                <input
                  type="file"
                  aria-label={label + "CSV"}
                  accept=".csv"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    update({ csv: "" });
                    if (file) update({ csv: await file.text() });
                  }}
                />
              </div>
            );
          })}
          <p>
            商品列 rank,product_id,title,image_url,keywords（短语用 | 分隔，可选
            spu、product_url、price_usd）。词榜列
            rank,original_search_term,search_popularity,search_growth_rate。下方可补充美国站竞品，每五席预留一席，余量回填。
          </p>
        </>
      )}
    </div>
  );
}

export function ShoeEvidence({ signal }: { signal?: string | null | undefined }) {
  if (!signal?.startsWith("shoe:")) return null;
  const [headline, ...parts] = signal.slice(signal.indexOf("|") + 1).split(" · ");
  return (
    <details className="max-w-full break-words rounded border p-2 text-xs">
      <summary className="cursor-pointer font-medium">
        {headline} · {parts[2]} · {parts[3]} · 查看依据
      </summary>
      <div className="mt-2 space-y-1">
        {parts.map((p, i) => (
          <p key={i}>{p}</p>
        ))}
      </div>
      <p className="mt-2">
        仍需人工核实货源。新入榜不代表新品，热度不代表销量。缺项不折算满分，各榜按名次占前 200
        的比例反向计分并向上取整，增速非正不加分，同词取高，每个词榜只计最高贡献。已匹配的同鞋型历史出单每单 5
        分，最多 15 分。季节按提前 35 天判断。
      </p>
    </details>
  );
}
