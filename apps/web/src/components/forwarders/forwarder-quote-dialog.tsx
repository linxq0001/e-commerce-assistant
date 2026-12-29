"use client";

import { Calculator, Info, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { AlertBanner } from "@/components/ui/alert-banner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { checkboxControlClass, FormField, inputControlClass } from "@/components/ui/form-field";
import { cn } from "@/lib/utils";
import {
  estimateShipmentCostCny,
  fixedFeeTotalCny,
  formatCny,
  formatSignedCnyDelta,
  type ForwarderItem,
} from "./forwarder-pricing-helpers";

const PREVIEW_CHECKPOINTS_KG = [0.5, 0.8, 1.0] as const;

interface QuoteFormState {
  name: string;
  internationalFreightCnyPerKg: string;
  packingFeeCny: string;
  operationFeeCny: string;
  lastMileFeeCny: string;
  enabled: boolean;
}

function initialFormState(item: ForwarderItem | null): QuoteFormState {
  if (!item) {
    return {
      name: "",
      internationalFreightCnyPerKg: "",
      packingFeeCny: "5",
      operationFeeCny: "0",
      lastMileFeeCny: "",
      enabled: true,
    };
  }
  return {
    name: item.name,
    internationalFreightCnyPerKg: String(item.internationalFreightCnyPerKg),
    packingFeeCny: String(item.packingFeeCny),
    operationFeeCny: String(item.operationFeeCny),
    lastMileFeeCny: String(item.lastMileFeeCny),
    enabled: item.enabled,
  };
}

function parseFinite(raw: string): number | null {
  if (raw.trim() === "") return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function ForwarderQuoteDialog({
  open,
  onOpenChange,
  item,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: ForwarderItem | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl gap-5">
        {open ? (
          <ForwarderQuoteDialogBody
            key={item ? `${item.forwarderId}:${item.updatedAt ?? ""}` : "create"}
            item={item}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ForwarderQuoteDialogBody({
  item,
  onClose,
}: {
  item: ForwarderItem | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const isEdit = item !== null;
  const [form, setForm] = useState<QuoteFormState>(() => initialFormState(item));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedQuote = useMemo(() => {
    const freight = parseFinite(form.internationalFreightCnyPerKg);
    const packing = parseFinite(form.packingFeeCny);
    const operation = parseFinite(form.operationFeeCny);
    const lastMile = parseFinite(form.lastMileFeeCny);
    if (
      freight === null || freight <= 0
      || packing === null || packing < 0
      || operation === null || operation < 0
      || lastMile === null || lastMile < 0
    ) {
      return null;
    }
    return {
      internationalFreightCnyPerKg: freight,
      packingFeeCny: packing,
      operationFeeCny: operation,
      lastMileFeeCny: lastMile,
    };
  }, [form]);

  const hasQuoteChanged = useMemo(() => {
    if (!item || !parsedQuote) return false;
    return (
      Math.abs(parsedQuote.internationalFreightCnyPerKg - item.internationalFreightCnyPerKg) > 0.0001
      || Math.abs(parsedQuote.packingFeeCny - item.packingFeeCny) > 0.0001
      || Math.abs(parsedQuote.operationFeeCny - item.operationFeeCny) > 0.0001
      || Math.abs(parsedQuote.lastMileFeeCny - item.lastMileFeeCny) > 0.0001
    );
  }, [item, parsedQuote]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = form.name.trim();
    if (!trimmedName) {
      setError("请填写货代名称。");
      return;
    }
    if (!parsedQuote) {
      setError("请检查四项报价：国际物流费须大于 0，其余费用须大于等于 0。");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const endpoint = isEdit
        ? `/api/selection/forwarders/${encodeURIComponent(item.forwarderId)}`
        : "/api/selection/forwarders";
      const payload = isEdit
        ? {
            name: trimmedName,
            ...parsedQuote,
            enabled: item.isPrimary ? true : form.enabled,
          }
        : {
            name: trimmedName,
            ...parsedQuote,
          };

      const res = await fetch(endpoint, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as { detail?: string } | null;
      if (!res.ok) {
        setError(body?.detail ?? (isEdit ? "保存货代报价失败。" : "创建货代失败。"));
        return;
      }

      toast.success(
        isEdit
          ? hasQuoteChanged
            ? `已保存「${trimmedName}」报价，关联商品已自动重算`
            : `已更新货代「${trimmedName}」`
          : `已创建货代「${trimmedName}」`,
      );
      onClose();
      router.refresh();
    } catch {
      setError("请求失败，请检查网络或服务状态后重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <span>{isEdit ? `编辑货代报价 · ${item.name}` : "新建货代"}</span>
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? "修改四项费用后，使用该货代的已入选商品会自动重算成本与建议售价。"
              : "录入新货代的四项费用，创建后即可在选品与比价中参与运费试算。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={onSubmit} className="space-y-4">
          <FormField label="货代名称" htmlFor="forwarder-dialog-name">
            <input
              id="forwarder-dialog-name"
              name="name"
              value={form.name}
              onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="例如：燕文美线 / 联宇快线 / 林小姐"
              required
              autoFocus
              className={inputControlClass}
            />
          </FormField>

          <div className="grid gap-3 sm:grid-cols-2">
            <FormField
              label="国际物流费（元/公斤）"
              htmlFor="forwarder-dialog-freight"
              hint="按包裹实际计费重量乘算"
            >
              <div className="relative">
                <input
                  id="forwarder-dialog-freight"
                  name="internationalFreightCnyPerKg"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={form.internationalFreightCnyPerKg}
                  onChange={(e) => setForm((prev) => ({ ...prev, internationalFreightCnyPerKg: e.target.value }))}
                  placeholder="110.00"
                  className={cn(inputControlClass, "pr-14 font-mono tabular-nums")}
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-[var(--text-muted)]">
                  ¥/kg
                </span>
              </div>
            </FormField>

            <FormField
              label="尾程费（元/票）"
              htmlFor="forwarder-dialog-last-mile"
              hint="目的国末端派送固定费用"
            >
              <div className="relative">
                <input
                  id="forwarder-dialog-last-mile"
                  name="lastMileFeeCny"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={form.lastMileFeeCny}
                  onChange={(e) => setForm((prev) => ({ ...prev, lastMileFeeCny: e.target.value }))}
                  placeholder="42.00"
                  className={cn(inputControlClass, "pr-12 font-mono tabular-nums")}
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-[var(--text-muted)]">
                  ¥/票
                </span>
              </div>
            </FormField>

            <FormField
              label="打包费（元/票）"
              htmlFor="forwarder-dialog-packing"
              hint="包材与贴单打包费用"
            >
              <div className="relative">
                <input
                  id="forwarder-dialog-packing"
                  name="packingFeeCny"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={form.packingFeeCny}
                  onChange={(e) => setForm((prev) => ({ ...prev, packingFeeCny: e.target.value }))}
                  placeholder="5.00"
                  className={cn(inputControlClass, "pr-12 font-mono tabular-nums")}
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-[var(--text-muted)]">
                  ¥/票
                </span>
              </div>
            </FormField>

            <FormField
              label="操作费（元/票）"
              htmlFor="forwarder-dialog-operation"
              hint="入库、核验或换标处理费"
            >
              <div className="relative">
                <input
                  id="forwarder-dialog-operation"
                  name="operationFeeCny"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={form.operationFeeCny}
                  onChange={(e) => setForm((prev) => ({ ...prev, operationFeeCny: e.target.value }))}
                  placeholder="0.00"
                  className={cn(inputControlClass, "pr-12 font-mono tabular-nums")}
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-[var(--text-muted)]">
                  ¥/票
                </span>
              </div>
            </FormField>
          </div>

          {/* 实时试算预览 */}
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                <Calculator className="size-3.5 text-[var(--accent-brand)]" aria-hidden="true" />
                实时单票运费试算
              </span>
              {parsedQuote ? (
                <span className="font-mono text-[var(--text-secondary)] tabular-nums">
                  固定费合计 {formatCny(fixedFeeTotalCny(parsedQuote))}/票
                </span>
              ) : (
                <span className="text-[var(--text-muted)]">填写完整四项报价后自动计算</span>
              )}
            </div>

            <div className="mt-2.5 grid grid-cols-3 gap-2">
              {PREVIEW_CHECKPOINTS_KG.map((weight) => {
                const nextCost = parsedQuote ? estimateShipmentCostCny(parsedQuote, weight) : null;
                const prevCost = item ? estimateShipmentCostCny(item, weight) : null;
                const delta = nextCost !== null && prevCost !== null ? nextCost - prevCost : null;
                return (
                  <div
                    key={weight}
                    className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
                  >
                    <div className="text-[11px] font-medium text-[var(--text-muted)]">{weight} kg 包裹</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                      {nextCost !== null ? formatCny(nextCost) : "—"}
                    </div>
                    {delta !== null && Math.abs(delta) >= 0.005 ? (
                      <div
                        className={cn(
                          "mt-0.5 font-mono text-[11px] font-medium tabular-nums",
                          delta < 0 ? "text-[var(--status-success-text)]" : "text-[var(--status-danger-text)]",
                        )}
                      >
                        {formatSignedCnyDelta(delta)}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {isEdit && hasQuoteChanged ? (
              <p className="mt-2.5 flex items-center gap-1.5 text-xs text-[var(--status-info-text)]">
                <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                检测到报价变动，保存后将自动重算关联已入选商品的成本与建议价。
              </p>
            ) : null}
          </div>

          {isEdit ? (
            <label
              className={cn(
                "flex items-start gap-2.5 rounded-lg border border-[var(--border-default)] px-3.5 py-2.5 text-sm",
                item.isPrimary ? "bg-[var(--bg-subtle)]/50 text-[var(--text-muted)]" : "bg-[var(--bg-surface)] text-[var(--text-secondary)]",
              )}
            >
              <input
                type="checkbox"
                name="enabled"
                checked={item.isPrimary ? true : form.enabled}
                disabled={item.isPrimary}
                onChange={(e) => setForm((prev) => ({ ...prev, enabled: e.target.checked }))}
                className={cn(checkboxControlClass, "mt-0.5")}
              />
              <span className="leading-5">
                <span className="block font-medium text-[var(--text-primary)]">启用该货代</span>
                <span className="text-xs text-[var(--text-muted)]">
                  {item.isPrimary
                    ? "当前为主货代，无法停用；如需停用请先将其他启用货代设为主货代。"
                    : "停用后不再参与选品自动比价，已历史关联的商品数据不受影响。"}
                </span>
              </span>
            </label>
          ) : null}

          {error ? (
            <AlertBanner tone="danger">
              <span className="inline-flex items-center gap-1.5">
                <Info className="size-3.5 shrink-0" aria-hidden="true" />
                {error}
              </span>
            </AlertBanner>
          ) : null}

          <DialogFooter className="pt-1">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {isEdit ? "保存报价" : "创建货代"}
            </Button>
          </DialogFooter>
        </form>
    </>
  );
}
