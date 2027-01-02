"use client";
import { useEffect, useState } from "react";
import { PageShell } from "@/components/ui/page-shell";
import { SelectionCenterSubnav } from "@/components/navigation/domain-subnav";
import { Button } from "@/components/ui/button";
import type { performanceReport } from "../../../../api/src/modules/selection/shoe-performance";

type Report = Awaited<ReturnType<typeof performanceReport>>;
type Item = Report["items"][number];
const pct = (n: number | null) => (n === null ? "—" : (100 * n).toFixed(1) + "%");
const cny = (n: number) => "¥" + n.toFixed(2);
const box = "rounded-xl border border-slate-200 bg-white p-4 shadow-sm";
const field = "rounded-md border bg-white px-3 py-2 text-sm min-w-0";
const endpoint = "/api/selection/shoe-performance";
const labels = {
  age: "最少上架天数",
  views: "最少曝光",
  clicks: "有效点击",
  orders: "潜力订单",
  units: "退货及亏损判定件数",
  ctr: "点击率下限",
  conversion: "转化率目标",
  cart: "加购率目标",
  returns: "退货预警线",
};
function Detail({ t, p }: { t: Item["total"]; p: Item }) {
  if (!t.days) return <p className="py-3 text-slate-500">没有经营记录</p>;
  return (
    <div className="space-y-3 py-3 text-sm">
      <p>
        {t.level} · 最长上架 {t.age} 天 · 有记录 {t.days} 天 · {t.reasons.join("，")}
      </p>
      <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 md:grid-cols-4">
        <span>曝光 {t.views}</span>
        <span>
          点击 {t.clicks} · {pct(t.ctr)}
        </span>
        <span>
          加购 {t.carts} · {pct(t.cart)}
        </span>
        <span>转化 {pct(t.conversion)}</span>
        <span>
          {t.orders} 单 / {t.units} 件
        </span>
        <span>
          退货 {t.returns} · {pct(t.returnRate)}
        </span>
        <span>实际利润率 {pct(t.margin)}</span>
        <span>折前报价 ${p.quote.toFixed(2)}</span>
      </div>
      <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-2 text-right tabular-nums">
        <span />
        <b>预估</b>
        <b>实际</b>
        {(
          [
            ["结算收入", t.estimatedRevenue, t.revenue],
            ["采购", p.unitPurchase * t.units, t.purchase],
            ["物流及其他", (p.unitCost - p.unitPurchase) * t.units, t.logistics],
            ["退货损耗", 0, t.loss],
            ["总成本", t.estimatedCost, t.cost],
            ["利润", t.estimatedProfit, t.profit],
          ] as const
        ).map(([key, a, b]) => (
          <div className="contents" key={key}>
            <span className="text-left">{key}</span>
            <span>{cny(a)}</span>
            <strong>{cny(b)}</strong>
          </div>
        ))}
      </div>
      <p>
        预估利润率 {pct(t.estimatedRevenue ? t.estimatedProfit / t.estimatedRevenue : null)} · 实际利润率{" "}
        {pct(t.margin)}
      </p>
      <p className="rounded bg-blue-50 p-3 text-blue-950">
        利润偏差 {cny(t.delta)} ·{" "}
        {Object.entries(t.contributions)
          .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
          .map(([k, v]) => k + " " + cny(v))
          .join(" / ")}
      </p>
    </div>
  );
}
export default function Page() {
  const [days, setDays] = useState(30),
    [sim, setSim] = useState(false),
    [filter, setFilter] = useState("全部"),
    [data, setData] = useState<Report>(),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0),
    [raw, setRaw] = useState("");
  useEffect(() => {
    let active = true;
    fetch(endpoint + "?days=" + days + "&simulated=" + sim, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error("无法读取复盘");
        const result = await r.json();
        if (active) setData(result);
      })
      .catch(() => {
        if (active) setNotice("读取失败，请刷新");
      });
    return () => {
      active = false;
    };
  }, [days, sim, reload]);
  const report = data?.days === days && data.simulated === sim ? data : undefined;
  async function save(body: object) {
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.detail || "保存失败");
      setNotice("已保存 " + result.saved + " 条");
      setReload((x) => x + 1);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }
  const items = report?.items ?? [];
  const sum = (k: "views" | "clicks" | "orders" | "profit" | "revenue" | "carts" | "units" | "returns" | "cost") =>
    items.reduce((s, p) => s + p.total[k], 0);
  const seen = items.filter((p) => p.total.days).length;
  const visible = items.filter((p) => filter === "全部" || p.total.level === filter);
  const example = items[0];
  return (
    <PageShell title="七店经营复盘" eyebrow="SHEIN US · 女鞋" subnav={<SelectionCenterSubnav />}>
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <select
            className={field}
            aria-label="数据来源"
            value={String(sim)}
            onChange={(e) => {
              setSim(e.target.value === "true");
              setFilter("全部");
              setNotice("");
            }}
          >
            <option value="false">经营导入</option>
            <option value="true">模拟沙盒</option>
          </select>
          <select
            className={field}
            aria-label="统计周期"
            value={days}
            onChange={(e) => {
              setDays(+e.target.value);
              setFilter("全部");
            }}
          >
            {[7, 14, 30, 0].map((n) => (
              <option key={n} value={n}>
                {n ? "近 " + n + " 天" : "累计"}
              </option>
            ))}
          </select>
          <span className="text-slate-500">
            截至 {report?.today} 北京时间 · {seen}/{items.length} 款有数据
          </span>
          <Button variant="secondary" onClick={() => setReload((x) => x + 1)}>
            刷新
          </Button>
        </div>
        {notice && (
          <p role="status" className="rounded bg-blue-50 p-3">
            {notice}
          </p>
        )}
        {sim && <p className="text-amber-800">模拟数据与经营导入隔离，不参与候选排序。</p>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {[
            ["曝光", sum("views")],
            ["点击", sum("clicks")],
            ["成交单量", sum("orders")],
            ["实际结算", cny(sum("revenue"))],
            ["实际利润", cny(sum("profit"))],
          ].map(([k, v]) => (
            <div key={k} className={box + " break-all"}>
              {k}
              <strong className="mt-2 block text-lg tabular-nums">{seen ? v : "—"}</strong>
            </div>
          ))}
        </div>
        {seen > 0 && (
          <div className="flex flex-wrap gap-3 text-slate-600">
            <span>点击率 {pct(sum("views") ? sum("clicks") / sum("views") : null)}</span>
            <span>
              加购 {sum("carts")} · {pct(sum("clicks") ? sum("carts") / sum("clicks") : null)}
            </span>
            <span>转化 {pct(sum("clicks") ? sum("orders") / sum("clicks") : null)}</span>
            <span>成交 {sum("units")} 件</span>
            <span>
              退货 {sum("returns")} 件 · {pct(sum("units") ? sum("returns") / sum("units") : null)}
            </span>
            <span>总成本 {cny(sum("cost"))}</span>
          </div>
        )}
        <details className={box}>
          <summary className="cursor-pointer font-semibold">数据导入与分层规则</summary>
          <p className="my-3">
            点击率按曝光，加购率和成交单转化率按点击，退货率按成交件数。金额统一为人民币。收入按未重复扣退货损耗的结算口径，物流包含其他履约成本。按成交件数折算预估，偏差为实际减预估，结算差异需另核折扣及账期。
          </p>
          {!sim && example && (
            <>
              <p>
                粘贴每日 JSON 数组，仅接受已发布店铺。选品 ID、店铺 ID
                和日期相同则整日替换。鞋型按系统分类，供应商填稳定标识。同款同周期标识冲突时跳过该维度。下方为格式示例。
              </p>
              <pre className="my-2 whitespace-pre-wrap break-all bg-slate-50 p-2 text-xs">
                {JSON.stringify([
                  {
                    selectionId: example.selectionId,
                    storeId: example.stores[0]?.storeId,
                    date: report?.today,
                    listed: report?.today,
                    style: example.style || "boot",
                    supplier: "工厂编号",
                    views: 1000,
                    clicks: 80,
                    carts: 15,
                    orders: 6,
                    units: 7,
                    returns: 1,
                    revenue: 1100,
                    purchase: 300,
                    logistics: 650,
                    loss: 20,
                  },
                ])}
              </pre>
              <textarea
                aria-label="每日数据"
                className={field + " w-full"}
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
              />
              <Button
                disabled={busy || !raw}
                onClick={() => {
                  try {
                    void save({ rows: JSON.parse(raw) });
                  } catch {
                    setNotice("请输入有效 JSON 数组");
                  }
                }}
              >
                批量导入
              </Button>
            </>
          )}
          {report && (
            <form
              key={String(sim) + reload}
              className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5"
              onSubmit={(e) => {
                e.preventDefault();
                void save({
                  simulated: sim,
                  rules: Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, Number(v)])),
                });
              }}
            >
              {Object.entries(report.rules).map(([k, v]) => (
                <label key={k}>
                  {labels[k as keyof typeof labels]}
                  <input
                    className={field + " w-full"}
                    name={k}
                    required
                    type="number"
                    step="any"
                    defaultValue={v}
                  />
                </label>
              ))}
              <Button disabled={busy}>保存规则</Button>
            </form>
          )}
          <p className="mt-2">
            比率填 0–1。上架天数或曝光不足先观察，预警优先。潜力款需有效点击、订单、盈利和加购或转化达标。
          </p>
        </details>
        <div className="flex flex-wrap gap-2">
          {["全部", "潜力款", "观察中", "淘汰预警"].map((f) => (
            <Button
              size="sm"
              key={f}
              variant={filter === f ? "primary" : "secondary"}
              onClick={() => setFilter(f)}
            >
              {f} {items.filter((p) => f === "全部" || p.total.level === f).length}
            </Button>
          ))}
        </div>
        {report && !visible.length && <div className={box}>暂无匹配商品。仅展示已生成共用稿的美国女鞋。</div>}
        {visible.map((p) => (
          <section className={box + " break-words"} key={p.selectionId + sim}>
            <header className="flex flex-wrap items-center gap-3">
              <strong className="text-base">{p.code}</strong>
              <b className={p.total.level === "淘汰预警" ? "text-red-700" : "text-blue-700"}>{p.total.level}</b>
              <span>{p.history[0]?.action}</span>
              <span>{p.stores.filter((s) => s.days).length}/7 店</span>
              {sim && (
                <Button disabled={busy} onClick={() => void save({ simulate: true, selectionId: p.selectionId })}>
                  模拟同步
                </Button>
              )}
            </header>
            <p className="my-2">{p.total.reasons.join(" · ")}</p>
            <details>
              <summary className="cursor-pointer font-semibold text-blue-700">七店明细与利润复盘</summary>
              <p className="mt-2 break-all">
                {p.selectionId} · {Object.values(p.dimensions).join(" / ")}
              </p>
              <Detail t={p.total} p={p} />
              {p.stores.map((s) => (
                <details key={s.storeId} className="border-t py-3">
                  <summary className="cursor-pointer break-all">
                    {s.storeId} · {s.days ? s.orders + " 单 · 利润 " + cny(s.profit) : "无数据"} · {s.status}
                  </summary>
                  <Detail t={s} p={p} />
                </details>
              ))}
              <form
                className="my-3 flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save({
                    ...Object.fromEntries(new FormData(e.currentTarget)),
                    selectionId: p.selectionId,
                    simulated: sim,
                  });
                }}
              >
                <select name="action" className={field}>
                  {["重点跟进", "继续观察", "确认淘汰", "拉黑复审"].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                <input className={field + " flex-1"} required name="note" placeholder="复盘备注" maxLength={500} />
                <Button disabled={busy}>保存复盘</Button>
              </form>
              <p>仅记录内部判断，不操作线上商品。</p>
              {p.history.map((h, i) => (
                <p key={i} className="mt-2 break-all">
                  {new Date(h.time).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })} · {h.action} · {h.note}
                </p>
              ))}
            </details>
          </section>
        ))}
        <section className={box}>
          <h2 className="font-semibold">策略反馈</h2>
          <p className="my-2">
            后续新批次只使用经营导入近 30 天同鞋型数据。潜力款数减预警款数，除以有记录款数，乘 4 取整，最多 ±4
            分。其他维度供复核。
          </p>
          {report?.groups.map((g) => (
            <div
              key={g.key + g.name}
              className="grid gap-2 break-all border-t border-slate-200 py-3 md:grid-cols-[1fr_2fr_1fr]"
            >
              <b>
                {g.key} · {g.name}
              </b>
              <span>
                动销 {pct(g.sellThrough)} · 转化 {pct(g.conversion)} · 利润率 {pct(g.margin)} · 退货{" "}
                {pct(g.returnRate)}
              </span>
              <span>
                {g.reason} {g.key === "鞋型" && days === 30 && !sim ? " · 修正 " + g.adjustment + " 分" : ""}
              </span>
            </div>
          ))}
        </section>
      </div>
    </PageShell>
  );
}
