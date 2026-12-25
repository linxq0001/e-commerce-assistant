"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AlertBanner } from "@/components/ui/alert-banner";
import { Button } from "@/components/ui/button";
import { checkboxControlClass, FormField, inputControlClass } from "@/components/ui/form-field";
import type { ForwarderDirectory } from "@/lib/product-selection-types";

type ForwarderRecord = ForwarderDirectory["items"][number];

const quoteFields = [
  { name: "internationalFreightCnyPerKg", label: "国际物流费（元/公斤）", step: "0.01", min: "0.01" },
  { name: "packingFeeCny", label: "打包费（元/票）", step: "0.01", min: "0" },
  { name: "operationFeeCny", label: "操作费（元/票）", step: "0.01", min: "0" },
  { name: "lastMileFeeCny", label: "尾程费（元/票）", step: "0.01", min: "0" },
] as const;

export function CreateForwarderForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fd = new FormData(form);
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/selection/forwarders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: String(fd.get("name") ?? "").trim(),
          internationalFreightCnyPerKg: Number(fd.get("internationalFreightCnyPerKg")),
          packingFeeCny: Number(fd.get("packingFeeCny")),
          operationFeeCny: Number(fd.get("operationFeeCny")),
          lastMileFeeCny: Number(fd.get("lastMileFeeCny")),
        }),
      });
      const body = await res.json().catch(() => null) as { detail?: string } | null;
      if (!res.ok) {
        setMessage({ tone: "danger", text: body?.detail ?? "创建货代失败。" });
        return;
      }
      form.reset();
      setMessage({ tone: "success", text: "货代已创建。" });
      router.refresh();
    } catch {
      setMessage({ tone: "danger", text: "请求失败，请稍后重试。" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-2">
      <FormField label="名称" htmlFor="new-forwarder-name">
        <input id="new-forwarder-name" name="name" required className={inputControlClass} />
      </FormField>
      {quoteFields.map((field) => (
        <FormField key={field.name} label={field.label} htmlFor={`new-${field.name}`}>
          <input
            id={`new-${field.name}`}
            name={field.name}
            type="number"
            step={field.step}
            min={field.min}
            required
            className={`${inputControlClass} font-mono`}
          />
        </FormField>
      ))}
      <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? "创建中…" : "创建货代"}
        </Button>
        {message ? <AlertBanner tone={message.tone}>{message.text}</AlertBanner> : null}
      </div>
    </form>
  );
}

export function SetPrimaryForwarderButton({ forwarderId }: { forwarderId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onClick() {
    setBusy(true);
    try {
      const res = await fetch("/api/selection/primary-forwarder", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ forwarderId }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { detail?: string } | null;
        window.alert(body?.detail ?? "设置主货代失败。");
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button variant="outline" size="sm" type="button" disabled={busy} onClick={onClick}>
      {busy ? "设置中…" : "设为主货代"}
    </Button>
  );
}

export function EditForwarderForm({ item }: { item: ForwarderRecord }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/selection/forwarders/${encodeURIComponent(item.forwarderId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: String(fd.get("name") ?? "").trim(),
          internationalFreightCnyPerKg: Number(fd.get("internationalFreightCnyPerKg")),
          packingFeeCny: Number(fd.get("packingFeeCny")),
          operationFeeCny: Number(fd.get("operationFeeCny")),
          lastMileFeeCny: Number(fd.get("lastMileFeeCny")),
          enabled: item.isPrimary ? true : fd.get("enabled") === "true",
        }),
      });
      const body = await res.json().catch(() => null) as { detail?: string } | null;
      if (!res.ok) {
        setMessage({ tone: "danger", text: body?.detail ?? "保存货代报价失败。" });
        return;
      }
      setMessage({ tone: "success", text: "报价已保存。" });
      router.refresh();
    } catch {
      setMessage({ tone: "danger", text: "请求失败，请稍后重试。" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-2">
      <FormField label="名称" htmlFor={`forwarder-${item.forwarderId}-name`}>
        <input
          id={`forwarder-${item.forwarderId}-name`}
          name="name"
          defaultValue={item.name}
          required
          className={inputControlClass}
        />
      </FormField>
      {quoteFields.map((field) => (
        <FormField
          key={field.name}
          label={field.label}
          htmlFor={`forwarder-${item.forwarderId}-${field.name}`}
        >
          <input
            id={`forwarder-${item.forwarderId}-${field.name}`}
            name={field.name}
            type="number"
            step={field.step}
            min={field.min}
            defaultValue={item[field.name]}
            required
            className={`${inputControlClass} font-mono`}
          />
        </FormField>
      ))}
      <label className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)] sm:col-span-2">
        <input
          type="checkbox"
          name="enabled"
          value="true"
          defaultChecked={item.enabled}
          disabled={item.isPrimary}
          className={checkboxControlClass}
        />
        启用（停用后不再进入报价对比；设为主货代的记录无法停用）
      </label>
      <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? "保存中…" : "保存报价"}
        </Button>
        {message ? <AlertBanner tone={message.tone}>{message.text}</AlertBanner> : null}
      </div>
    </form>
  );
}
