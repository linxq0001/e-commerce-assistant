"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

type ImportKind = "official-orders" | "forwarder-ledger";
type StoreOption = { storeId: string; name: string };

export function OrderProfitImport({ stores }: { stores: StoreOption[] }) {
  const router = useRouter();
  const officialRef = useRef<HTMLInputElement>(null);
  const ledgerRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<ImportKind | null>(null);
  const [messages, setMessages] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [selectedStoreId, setSelectedStoreId] = useState(stores[0]?.storeId ?? "");
  const storeId = stores.some((store) => store.storeId === selectedStoreId)
    ? selectedStoreId
    : (stores[0]?.storeId ?? "");

  async function upload(kind: ImportKind, input: HTMLInputElement | null) {
    const files = input?.files ? [...input.files] : [];
    if (files.length === 0) {
      setError("请选择要导入的文件。");
      return;
    }
    if (kind === "official-orders" && !storeId) {
      setError("请选择官方订单所属店铺。");
      return;
    }
    setBusy(kind);
    setError("");
    setMessages([]);
    const results: string[] = [];
    let failed = "";
    for (const file of files) {
      const formData = new FormData();
      formData.set("file", file);
      if (kind === "official-orders") formData.set("storeId", storeId);
      try {
        const response = await fetch(`/api/settlement/imports/${kind}`, { method: "POST", body: formData });
        const body = await response.json().catch(() => undefined) as { notice?: string; error?: string } | undefined;
        if (response.ok) results.push(body?.notice ?? `${file.name}：已导入。`);
        else failed = body?.error ?? `${file.name}：导入失败。`;
      } catch {
        failed = `${file.name}：结算服务暂时不可用。`;
      }
      if (failed) break;
    }
    setMessages(results);
    setError(failed);
    setBusy(null);
    if (!failed && input) input.value = "";
    router.refresh();
  }

  return (
    <section className="flex flex-col gap-3 rounded-md border border-stone-300 bg-white/70 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:gap-4">
        <div className="flex flex-1 flex-col gap-2">
          <label className="text-xs font-medium text-stone-500" htmlFor="official-orders-file">
            官方订单导出
          </label>
          <select
            aria-label="官方订单所属店铺"
            value={storeId}
            onChange={(event) => setSelectedStoreId(event.target.value)}
            disabled={busy !== null || stores.length === 0}
            className="min-h-10 rounded-md border border-stone-300 bg-white px-3 text-sm disabled:opacity-60"
          >
            {stores.length === 0 ? <option value="">暂无可用的 SHEIN 店铺</option> : null}
            {stores.map((store) => <option key={store.storeId} value={store.storeId}>{store.name}</option>)}
          </select>
          <div className="flex items-center gap-2">
            <input
              id="official-orders-file"
              ref={officialRef}
              type="file"
              accept=".xlsx,.xls"
              className="min-h-10 w-full rounded-md border border-stone-300 bg-white px-3 text-sm file:mr-3 file:rounded-sm file:border-0 file:bg-stone-900 file:px-3 file:py-1.5 file:text-stone-50"
            />
            <button
              type="button"
              disabled={busy !== null || !storeId}
              onClick={() => upload("official-orders", officialRef.current)}
              className="min-h-10 shrink-0 rounded-md bg-stone-900 px-4 text-sm font-medium text-stone-50 hover:bg-stone-800 disabled:opacity-50"
            >
              {busy === "official-orders" ? "导入中…" : "导入"}
            </button>
          </div>
        </div>
        <div className="flex flex-1 flex-col gap-2">
          <label className="text-xs font-medium text-stone-500" htmlFor="forwarder-ledger-file">
            货代收货台账（可多选）
          </label>
          <div className="flex items-center gap-2">
            <input
              id="forwarder-ledger-file"
              ref={ledgerRef}
              type="file"
              accept=".xlsx,.xls"
              multiple
              className="min-h-10 w-full rounded-md border border-stone-300 bg-white px-3 text-sm file:mr-3 file:rounded-sm file:border-0 file:bg-stone-900 file:px-3 file:py-1.5 file:text-stone-50"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => upload("forwarder-ledger", ledgerRef.current)}
              className="min-h-10 shrink-0 rounded-md bg-stone-900 px-4 text-sm font-medium text-stone-50 hover:bg-stone-800 disabled:opacity-50"
            >
              {busy === "forwarder-ledger" ? "导入中…" : "导入"}
            </button>
          </div>
        </div>
      </div>
      {error ? (
        <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900">{error}</p>
      ) : null}
      {messages.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-emerald-900">
          {messages.map((message) => <li key={message}>{message}</li>)}
        </ul>
      ) : null}
    </section>
  );
}
