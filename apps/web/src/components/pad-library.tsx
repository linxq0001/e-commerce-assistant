"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { inputControlClass } from "@/components/ui/form-field";

type State = { path?: string; category?: string; categories?: string[]; name?: string; options?: string[]; error?: string };

export function PadLibrary({ draft }: { draft?: string }) {
  const url = draft
    ? `/api/publishing/platform-drafts/${encodeURIComponent(draft)}/pad`
    : "/api/publishing/pad-library";
  const [category, setCategory] = useState("");
  const [state, setState] = useState<State>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const selectionUrl = category ? url + "?category=" + encodeURIComponent(category) : url;
  useEffect(() => {
    const controller = new AbortController();
    fetch(selectionUrl, { signal: controller.signal }).then(r => r.json()).then(data => {
      setState(data);
      setMessage(data.detail ?? "");
    }).catch(() => { if (!controller.signal.aborted) setMessage("垫图库暂不可用"); });
    return () => controller.abort();
  }, [selectionUrl]);
  useEffect(() => {
    if (!state.error || !draft || category) return;
    const timer = setInterval(() => {
      fetch(url).then(r => r.json()).then(data => { if (data.name) setState(data); }).catch(() => {});
    }, 15000);
    return () => clearInterval(timer);
  }, [state.error, draft, category, url]);
  async function save(value: string) {
    setBusy(true);
    try {
      const res = await fetch(selectionUrl, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(draft ? { choice: value } : { path: value }) });
      const data = await res.json();
      if (res.ok) { setState(data); setCategory(""); }
      setMessage(res.ok ? "已保存" : data.detail ?? "保存失败");
    } catch { setMessage("垫图库暂不可用"); }
    finally { setBusy(false); }
  }
  return <div className="mb-3 rounded-lg border p-4 text-sm">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <strong>{draft ? "首次上架垫图" : "垫图库文件夹"}</strong>
      {draft ? (
        <span className="text-xs text-[var(--text-muted)]">
          每个颜色固定占用 3 个图位，原图建议保留前 8 张（合计最多 11 张）
        </span>
      ) : null}
    </div>
    {draft ? <div className="mt-2 flex flex-wrap items-center gap-3">
      {state.name ? <>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url + "?preview=" + encodeURIComponent(state.name)} alt="当前垫图" className="h-20 w-16 object-contain" />
        <span>每个颜色上传同一张图三次</span>
      </> : null}
      <select aria-label="垫图分类" value={category || state.category || ""} disabled={busy}
        onChange={e => setCategory(e.target.value)}>
        {state.categories?.map(name => <option key={name}>{name}</option>)}
      </select>
      <select aria-label="指定垫图" className="max-w-64" disabled={busy} value={state.name ?? ""}
        onChange={e => void save(e.target.value)}>
        <option disabled value="">选择图片</option>
        {state.name && !state.options?.includes(state.name) ? <option>{state.name}</option> : null}
        {state.options?.map(name => <option key={name}>{name}</option>)}
      </select>
      <Button type="button" disabled={busy} onClick={() => void save("random")}>重新随机</Button>
    </div> : <div className="mt-2 flex gap-2">
      <input aria-label="垫图库路径" className={inputControlClass} value={state.path ?? ""}
        onChange={e => setState({ path: e.target.value })} />
      <Button type="button" disabled={busy || !state.path} onClick={() => void save(state.path ?? "")}>保存路径</Button>
    </div>}
    <span role="status">{message || state.error}</span>
  </div>;
}
