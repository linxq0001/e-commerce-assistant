"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function PublishingBackupActions() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function downloadBackup() {
    setBusy(true);
    try {
      const res = await fetch("/api/publishing/backups", { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { detail?: string } | null;
        toast.error(body?.detail ?? "导出备份失败。");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "publishing-service-backup.zip";
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(false);
    }
  }

  async function restoreBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("backup");
    if (!(file instanceof File)) return;
    setBusy(true);
    try {
      const bytes = await file.arrayBuffer();
      const res = await fetch("/api/publishing/restores", {
        method: "POST",
        headers: { "content-type": "application/zip" },
        body: bytes,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { detail?: string } | null;
        toast.error(body?.detail ?? "恢复备份失败。");
        return;
      }
      toast.success("备份已恢复");
      form.reset();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={restoreBackup}
      className="absolute right-0 top-11 z-20 w-60 sm:w-72 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-panel)]"
    >
      <button
        type="button"
        onClick={downloadBackup}
        disabled={busy}
        className="mb-4 block text-sm underline disabled:opacity-50"
      >
        下载备份
      </button>
      <label htmlFor="publishing-backup" className="block text-sm font-medium text-[var(--text-primary)]">
        发布备份 ZIP
      </label>
      <input
        id="publishing-backup"
        name="backup"
        type="file"
        accept="application/zip,.zip"
        required
        className="mt-2 block w-full text-xs text-[var(--text-secondary)]"
      />
      <Button variant="default" size="sm" type="submit" disabled={busy} className="mt-3 w-full">
        {busy ? "处理中…" : "恢复到空数据集"}
      </Button>
    </form>
  );
}
