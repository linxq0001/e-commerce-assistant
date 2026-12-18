import { AlertBanner } from "@/components/ui/alert-banner";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { checkboxControlClass, FormField, inputControlClass } from "@/components/ui/form-field";
import { PageShell } from "@/components/ui/page-shell";
import { loadForwarderDirectory } from "@/lib/product-selection-service-client";

export const dynamic = "force-dynamic";

const quoteFields = [
  { name: "internationalFreightCnyPerKg", label: "国际物流费（元/公斤）", step: "0.01", min: "0.01" },
  { name: "packingFeeCny", label: "打包费（元/票）", step: "0.01", min: "0" },
  { name: "operationFeeCny", label: "操作费（元/票）", step: "0.01", min: "0" },
  { name: "lastMileFeeCny", label: "尾程费（元/票）", step: "0.01", min: "0" },
] as const;

export default async function ForwardersPage({
  searchParams,
}: {
  searchParams?: Promise<{ notice?: string; error?: string }>;
}) {
  const params = await (searchParams ?? Promise.resolve<{ notice?: string; error?: string }>({}));
  const directory = await loadForwarderDirectory();

  const banners = (
    <>
      {params.notice ? <AlertBanner tone="success">{params.notice}</AlertBanner> : null}
      {params.error ? <AlertBanner tone="danger">{params.error}</AlertBanner> : null}
      {!directory ? (
        <AlertBanner tone="danger">暂时读不到货代目录，确认选品服务已启动后再打开本页。</AlertBanner>
      ) : null}
    </>
  );

  return (
    <PageShell
      width="narrow"
      eyebrow="选品与供货"
      title="货代报价"
      description="维护每家货代的四项报价。改价后，使用该货代的已入选商品会自动重算成本与建议价。"
      banner={params.notice || params.error || !directory ? banners : undefined}
    >
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>新建货代</CardTitle>
          </CardHeader>
          <CardContent>
            <form action="/api/selection/forwarders" method="post" className="grid gap-3 sm:grid-cols-2">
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
              <div className="sm:col-span-2">
                <Button variant="primary" type="submit">创建货代</Button>
              </div>
            </form>
          </CardContent>
        </Card>

        {directory ? directory.items.map((item) => (
          <Card key={item.forwarderId}>
            <CardHeader>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>{item.name}</CardTitle>
                {item.isPrimary ? <StatusBadge tone="warning">主货代</StatusBadge> : null}
                {!item.enabled ? <StatusBadge tone="neutral">已停用</StatusBadge> : null}
              </div>
              {!item.isPrimary && item.enabled ? (
                <form action={`/api/selection/forwarders/${encodeURIComponent(item.forwarderId)}/primary`} method="post">
                  <Button variant="outline" size="sm" type="submit">设为主货代</Button>
                </form>
              ) : null}
            </CardHeader>
            <CardContent>
              <form action={`/api/selection/forwarders/${encodeURIComponent(item.forwarderId)}`} method="post" className="grid gap-3 sm:grid-cols-2">
                <input type="hidden" name="enabledPresent" value="1" />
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
                  {item.isPrimary ? <input type="hidden" name="enabled" value="true" /> : null}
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
                <div className="sm:col-span-2">
                  <Button variant="primary" type="submit">保存报价</Button>
                </div>
              </form>
            </CardContent>
          </Card>
        )) : null}
      </div>
    </PageShell>
  );
}
