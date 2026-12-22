import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { RuleDrivenDynamicFields } from "../../src/components/rule-driven-dynamic-fields.js";
import {
  shouldPollStoreRecoveries,
  StoreManagementWorkspace,
} from "../../src/components/store-management-workspace.js";
import { readRuleDrivenDynamicFields } from "../../src/lib/rule-driven-dynamic-field-form.js";

describe("dynamic fields and store management controls", () => {
  test("类目仅返回普通属性时直接展开字段", () => {
    const html = renderToStaticMarkup(<RuleDrivenDynamicFields fields={{}} rules={{
      material: { required: false, label: "鞋面材质", control: "select", options: ["pu"], optionLabels: { pu: "PU" }, constraints: {} },
    }} />);
    expect(html).toContain("<details open");
    expect(html).toContain("鞋面材质");
  });

  test("preserves multi-select and ratio-list controls and supports confirming AI suggestions", () => {
    const html = renderToStaticMarkup(<RuleDrivenDynamicFields
      fields={{
        materials: { value: [{ optionId: "pu", ratio: 100 }], source: "ai_suggestion", reason: "来源参数写明 PU" },
        occasions: { value: ["casual"], source: "manual" },
      }}
      rules={{
        materials: {
          required: true, label: "材质成分", control: "ratio-list",
          options: ["pu", "leather"], optionLabels: { pu: "PU", leather: "真皮" }, constraints: { ratioTotal: 100 },
        },
        occasions: {
          required: false, label: "适用场合", control: "multi-select",
          options: ["casual", "party"], optionLabels: { casual: "日常", party: "派对" }, constraints: {},
        },
      }}
    />);

    expect(html).toContain('name="dynamicFieldControl-materials" value="ratio-list"');
    expect(html).toContain('name="dynamicFieldControl-occasions" value="multi-select"');
    expect(html).toContain('name="dynamicRatio-materials-pu"');
    expect(html).toContain('name="dynamicConfirm" value="materials"');
    expect(html).toContain("必填属性");
    expect(html.replace(/<[^>]+>/g, "")).toContain("已确认 0 / 1 · 1 项待确认");
    expect(html).toMatch(/<details open[^>]*><summary[^>]*><span>普通属性/);
    expect(html).toContain("sm:grid-cols-2");
    expect(html).toContain("AI 候选");
    expect(html).toContain("人工确认");
    expect(html).not.toContain("#efd6d5");

    const unconfirmedForm = new FormData();
    unconfirmedForm.append("dynamicFieldId", "materials");
    unconfirmedForm.set("dynamicFieldControl-materials", "ratio-list");
    unconfirmedForm.append("dynamic-materials", "pu");
    unconfirmedForm.set("dynamicRatio-materials-pu", "100");
    unconfirmedForm.append("dynamicFieldId", "occasions");
    unconfirmedForm.set("dynamicFieldControl-occasions", "multi-select");
    unconfirmedForm.append("dynamic-occasions", "casual");
    unconfirmedForm.append("dynamic-occasions", "party");

    const parsedUnconfirmed = readRuleDrivenDynamicFields(unconfirmedForm, {
      materials: { value: [{ optionId: "pu", ratio: 100 }], source: "ai_suggestion" },
    });
    expect(parsedUnconfirmed.materials).toEqual({ value: [{ optionId: "pu", ratio: 100 }], source: "ai_suggestion" });
    expect(parsedUnconfirmed.occasions).toEqual({ value: ["casual", "party"], source: "manual" });

    unconfirmedForm.append("dynamicConfirm", "materials");
    const parsedConfirmed = readRuleDrivenDynamicFields(unconfirmedForm, {
      materials: { value: [{ optionId: "pu", ratio: 100 }], source: "ai_suggestion" },
    });
    expect(parsedConfirmed.materials).toEqual({ value: [{ optionId: "pu", ratio: 100 }], source: "manual" });
  });

  test("renders store defaults and submission mode controls in StoreManagementWorkspace", () => {
    const html = renderToStaticMarkup(<StoreManagementWorkspace
      data={{
        available: true,
        stores: [{
          storeId: "store-1",
          name: "SHEIN 美国女鞋店",
          platform: "shein-us-marketplace",
          platformStoreId: "GS1234567",
          connectionStatus: "connected",
          proxyUrl: "http://127.0.0.1:7903",
          createdAt: "2026-09-10T00:00:00.000Z",
          submissionMode: "manual",
          defaults: { warehouse: "west", currency: "USD" },
        }],
      }}
    />);

    expect(html).toContain('action="/api/publishing/stores/store-1/defaults?returnTo=/stores"');
    expect(html).toContain('action="/api/publishing/stores/store-1/submission-mode"');
    expect(html).toContain("发布默认值（仓库 / 币种）");
    expect(html).toContain("切换为自动提交");
    expect(html).toContain('value="west"');
    expect(html).toContain('value="USD"');
  });

  test("guards Ziniao unbound login, shows Chinese recovery states, cancel action, and provider diagnostics", () => {
    const html = renderToStaticMarkup(<StoreManagementWorkspace
      publishingAvailable={true}
      browserSettings={{ activeProvider: "ziniao", availableProviders: ["cloak", "ziniao"] }}
      ziniao={{
        available: false,
        stores: [],
        diagnostic: "紫鸟客户端未启动。",
      }}
      data={{
        available: true,
        stores: [
          {
            storeId: "store-unbound",
            name: "未绑定新店",
            platform: "shein-us-marketplace",
            platformStoreId: "GS30001",
            connectionStatus: "not_connected",
            proxyUrl: null,
            createdAt: "2026-09-10T00:00:00.000Z",
          },
          {
            storeId: "store-waiting",
            name: "登录中女鞋店",
            platform: "shein-us-marketplace",
            platformStoreId: "GS30002",
            connectionStatus: "needs_login",
            proxyUrl: null,
            createdAt: "2026-09-10T00:00:00.000Z",
            browserBindings: {
              ziniao: { externalStoreId: "zn-1", externalStoreName: "紫鸟一店", verifiedAt: "2026-09-10T00:00:00.000Z" },
            },
            connectionRecovery: {
              recoveryId: "rec-1",
              status: "waiting_login",
              detailCode: null,
              attempts: 1,
              lastCheckedAt: null,
              nextCheckAt: null,
              endedAt: null,
            },
          },
          {
            storeId: "store-expired",
            name: "超时店铺",
            platform: "shein-us-marketplace",
            platformStoreId: "GS30003",
            connectionStatus: "needs_login",
            proxyUrl: null,
            createdAt: "2026-09-10T00:00:00.000Z",
            browserBindings: {
              ziniao: { externalStoreId: "zn-2", externalStoreName: "紫鸟二店", verifiedAt: "2026-09-10T00:00:00.000Z" },
            },
            connectionRecovery: {
              recoveryId: "rec-2",
              status: "needs_attention",
              detailCode: "connection_recovery_expired",
              attempts: 8,
              lastCheckedAt: "2026-09-10T00:04:00.000Z",
              nextCheckAt: null,
              endedAt: "2026-09-10T00:05:00.000Z",
            },
          },
        ],
      }}
    />);

    expect(html).not.toContain("not connected");
    expect(html).not.toContain("waiting login");
    expect(html).toContain("未连接");
    expect(html).toContain("等待店铺登录");
    expect(html).toContain("先绑定紫鸟店铺");
    expect(html).toContain("重新打开登录窗口");
    expect(html).toContain('action="/api/publishing/stores/store-waiting/cancel-recovery?returnTo=/stores"');
    expect(html).toContain("取消等待");
    expect(html).toContain("紫鸟客户端未启动。");
    expect(html).toContain("紫鸟一店（已绑定）");
    expect(html).toContain("超过 5 分钟自动停止");
    expect(html).toContain("正在自动检测登录状态");

    expect(shouldPollStoreRecoveries({
      visible: true,
      stores: [{ connectionRecovery: { recoveryId: "r1", status: "waiting_login", detailCode: null, attempts: 0, lastCheckedAt: null, nextCheckAt: null, endedAt: null } }],
    })).toBe(true);
    expect(shouldPollStoreRecoveries({
      visible: true,
      stores: [{ connectionRecovery: { recoveryId: "r2", status: "needs_attention", detailCode: "connection_recovery_expired", attempts: 5, lastCheckedAt: null, nextCheckAt: null, endedAt: "2026-09-10T00:05:00.000Z" } }],
    })).toBe(false);
    expect(shouldPollStoreRecoveries({ visible: false, stores: [{ connectionRecovery: { recoveryId: "r1", status: "waiting_login", detailCode: null, attempts: 0, lastCheckedAt: null, nextCheckAt: null, endedAt: null } }] })).toBe(false);
  });
});
