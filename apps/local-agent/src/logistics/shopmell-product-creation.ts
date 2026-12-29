import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { createShopmellColorAiMatcher, readShopmellBindAiConfig, translateShopmellTitle, type ShopmellColorAiMatcher } from "./shopmell-bind-ai.js";
import { matchShopmellCandidate, normalizeSize, type ParsedOrderItemSpec } from "./shopmell-product-matcher.js";
import type { LogisticsProductCreationPayload } from "./types.js";

interface PackageMeasures {
  weightGrams?: number;
  dimensionsCm?: { length: number; width: number; height: number };
}

interface SourceImage {
  resourceId: string;
  resourceRef: string;
  kind: string;
  role: string | null;
  mimeType: string;
}

interface CollectedOffer {
  sourceProductId: string;
  archived: boolean;
  source: { platform: string; productId: string; canonicalUrl: string };
  title: { text: string };
  purchasePrice: { money: { currency: string; amount: string } } | null;
  package?: PackageMeasures;
  resources: SourceImage[];
  variants: {
    axes: Array<{ code: string; name?: string; values: Array<{ valueId: string; label: string }> }>;
    skus: Array<{
      enabled: boolean;
      selections: Array<{ axisCode: string; valueId: string }>;
      imageResourceIds: string[];
      package?: PackageMeasures;
    }>;
  };
}

type ImageFile = { name: string; mimeType: string; buffer: Buffer };

export interface ShopmellCreationData {
  spu: string;
  title: string;
  englishTitle: string;
  url: string;
  costPrice: number;
  mainImage: ImageFile;
  skuImages: Map<string, ImageFile>;
  skus: Array<{
    color: string;
    size: string;
    imageRef?: string;
    weight?: number;
    length?: number;
    width?: number;
    height?: number;
  }>;
}

function collectedPurchasePrice(offer: CollectedOffer): number | undefined {
  const money = offer.purchasePrice?.money;
  const value = Number(money?.amount);
  return money?.currency === "CNY" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function purchaseOfferId(link: string): string | undefined {
  const url = URL.parse(link);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.hostname !== "detail.1688.com") return undefined;
  return /^\/offer\/(\d+)\.html\/?$/.exec(url.pathname)?.[1];
}

class CollectedMediaMissingError extends Error {}

async function supplierLinkUnavailable(link: string): Promise<boolean> {
  const response = await fetch(link, { redirect: "manual", signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
  if (!response) return false;
  void response.body?.cancel().catch(() => undefined);
  if (response.status === 404 || response.status === 410) return true;
  const location = response.headers.get("location");
  const redirected = location ? URL.parse(location, link) : null;
  return response.status >= 300 && response.status < 400 && redirected?.hostname === "page.1688.com" &&
    redirected.pathname === "/shtml/static/wrongpage.html";
}

export async function prepareShopmellCreationData(
  offer: CollectedOffer,
  order: ParsedOrderItemSpec,
  readImage: (image: SourceImage) => Promise<ImageFile>,
  translate = translateShopmellTitle,
  options: { readSelectionPrice?: () => Promise<number | undefined>; aiMatcher?: ShopmellColorAiMatcher | undefined } = {},
): Promise<ShopmellCreationData> {
  if (offer.archived || offer.source.platform !== "1688" || offer.source.productId !== order.spu) {
    throw new Error("1688 采集商品与订单货号不一致。");
  }
  const title = offer.title.text.trim();
  const images = offer.resources.filter((image) => image.kind === "image" && image.mimeType.startsWith("image/"));
  const mainCandidates = [...images.filter((image) => image.role === "main"), ...images.filter((image) => image.role === "gallery")];
  let [main] = mainCandidates;
  if (!title || !main) throw new Error("1688 采集商品缺少标题或主图。");
  const costPrice = collectedPurchasePrice(offer) ?? await options.readSelectionPrice?.();
  if (typeof costPrice !== "number" || !Number.isFinite(costPrice) || costPrice <= 0) {
    throw new Error(`SPU ${order.spu} 缺少有效人民币采购价，未查到货号及 1688 链接均一致的唯一已入选商品供货价。`);
  }

  const { axes, skus: sourceSkus } = offer.variants;
  const colors = axes.filter((axis) => /颜色|色系|colou?r/i.test(axis.name ?? axis.code));
  const sizes = axes.filter((axis) => /尺码|尺寸|鞋码|size/i.test(axis.name ?? axis.code));
  const [colorAxis] = colors;
  const [sizeAxis] = sizes;
  if (axes.length !== 2 || colors.length !== 1 || sizes.length !== 1 || !colorAxis || !sizeAxis || colorAxis === sizeAxis) {
    throw new Error("无法从 1688 采集商品唯一识别颜色和尺码。");
  }
  const skus: ShopmellCreationData["skus"] = [];
  const distinctSpecs = new Set<string>();
  for (const sku of sourceSkus.filter((item) => item.enabled)) {
    const pickedColor = sku.selections.find(({ axisCode }) => axisCode === colorAxis.code);
    const pickedSize = sku.selections.find(({ axisCode }) => axisCode === sizeAxis.code);
    const color = colorAxis.values.find(({ valueId }) => valueId === pickedColor?.valueId)?.label.trim();
    const size = normalizeSize(sizeAxis.values.find(({ valueId }) => valueId === pickedSize?.valueId)?.label ?? "");
    if (!color || !size || /[-–—]/.test(color) || /[-–—]/.test(size)) {
      throw new Error("1688 采集商品存在无法转换为 ShopMell 颜色和尺码的规格。");
    }
    const key = JSON.stringify([color, size]);
    if (distinctSpecs.has(key)) throw new Error("1688 采集商品存在重复的颜色尺码组合。");
    distinctSpecs.add(key);
    const weight = sku.package?.weightGrams ?? offer.package?.weightGrams;
    const dimensions = sku.package?.dimensionsCm ?? offer.package?.dimensionsCm;
    const image = images.find(({ resourceId }) => sku.imageResourceIds.includes(resourceId));
    skus.push({
      color,
      size,
      ...(image && image.resourceRef !== main.resourceRef ? { imageRef: image.resourceRef } : {}),
      ...(weight && weight > 0 ? { weight: weight / 1000 } : {}),
      ...(dimensions ?? {}),
    });
  }
  const candidates = skus.map(({ color, size }, index) => ({
    spsku: String(index), sku0: `${order.spu}_${index}_${size}`, specText: `${color}-${size}`,
  }));
  if ((await matchShopmellCandidate(order, candidates, options.aiMatcher)).status !== "matched") {
    throw new Error("1688 采集商品未唯一包含当前订单的颜色和尺码。");
  }

  let mainImage: ImageFile | undefined;
  for (const image of mainCandidates) {
    try {
      mainImage = await readImage(image);
      main = image;
      break;
    } catch (error) {
      if (!(error instanceof CollectedMediaMissingError)) throw error;
    }
  }
  if (!mainImage) throw new Error("1688 采集商品的主图和图库文件均无法读取。");

  const skuImagesToLoad = images.filter(
    (image, index) =>
      image.resourceRef !== main.resourceRef
      && skus.some(({ imageRef }) => imageRef === image.resourceRef)
      && images.findIndex((candidate) => candidate.resourceRef === image.resourceRef) === index,
  );
  const [englishTitle, loadedSkuImages] = await Promise.all([
    translate(title),
    Promise.all(
      skuImagesToLoad.map(async (image) => {
        try {
          return [image.resourceRef, await readImage(image)] as const;
        } catch (error) {
          if (!(error instanceof CollectedMediaMissingError)) throw error;
          return undefined;
        }
      }),
    ),
  ]);
  if (!englishTitle.trim() || englishTitle.length > 100) throw new Error("缺少有效的 ShopMell 英文标题。");
  const skuImages = new Map<string, ImageFile>(
    loadedSkuImages.filter((entry): entry is readonly [string, ImageFile] => entry !== undefined),
  );
  return {
    spu: order.spu, title, englishTitle, url: offer.source.canonicalUrl, costPrice,
    mainImage, skuImages, skus,
  };
}

export interface CreateShopmellProductWriterOptions {
  dataDir: string;
  fetchProductCreationData?: (spu: string) => Promise<LogisticsProductCreationPayload | null>;
  env?: NodeJS.ProcessEnv;
}

export function createShopmellProductWriter(
  dataDirOrOptions: string | CreateShopmellProductWriterOptions,
  envArg = process.env,
) {
  const dataDir = typeof dataDirOrOptions === "string" ? dataDirOrOptions : dataDirOrOptions.dataDir;
  const env = typeof dataDirOrOptions === "string" ? envArg : (dataDirOrOptions.env ?? process.env);
  const fetchProductCreationData =
    typeof dataDirOrOptions === "string" ? undefined : dataDirOrOptions.fetchProductCreationData;
  const aiConfig = readShopmellBindAiConfig(env);
  const aiMatcher = aiConfig ? createShopmellColorAiMatcher(aiConfig) : undefined;
  const pendingDir = join(dataDir, "shopmell-creation-pending");
  const pendingPath = (spu: string) => join(pendingDir, `${spu}.pending`);

  return {
    async prepare(order: ParsedOrderItemSpec) {
      if (!fetchProductCreationData) {
        throw new Error("未配置云端商品创建数据接口，无法创建 ShopMell 商品。");
      }
      const payload = await fetchProductCreationData(order.spu);
      if (!payload) {
        throw new Error(`找不到唯一的 1688 采集商品 ${order.spu}。`);
      }
      const offer = payload.offer as CollectedOffer;
      const code = offer.source.productId.trim();
      const offerId = purchaseOfferId(offer.source.canonicalUrl);
      const selectionCandidates = payload.selectionCandidates ?? [];
      if (selectionCandidates.length > 200) {
        throw new Error(`SPU ${code} 的选品查询结果过多，无法核实唯一供货价。`);
      }
      const matches = offerId
        ? selectionCandidates.filter(
            (item) =>
              item.decision === "selected" &&
              item.productCode.trim().toLowerCase() === code.toLowerCase() &&
              purchaseOfferId(item.supplierProductUrl) === offerId,
          )
        : [];
      const matchedSelection = matches.length === 1 ? matches[0] : undefined;

      const imageByResourceId = new Map(payload.images.map((img) => [img.resourceId, img]));
      const data = await prepareShopmellCreationData(
        offer,
        order,
        async (image) => {
          const found = imageByResourceId.get(image.resourceId);
          if (!found) throw new CollectedMediaMissingError();
          return {
            name: found.name,
            mimeType: found.mimeType,
            buffer: Buffer.from(found.base64, "base64"),
          };
        },
        translateShopmellTitle,
        {
          readSelectionPrice: async () => matchedSelection?.supplierPriceCny,
          aiMatcher,
        },
      );
      const backups =
        matchedSelection?.backupSupplierProductUrls?.filter(
          (link) => Boolean(purchaseOfferId(link)) && purchaseOfferId(link) !== purchaseOfferId(data.url),
        ) ?? [];
      if (backups.length > 0 && (await supplierLinkUnavailable(data.url))) {
        for (const link of backups) {
          if (await supplierLinkUnavailable(link)) continue;
          return { ...data, url: link };
        }
        throw new Error(`SPU ${data.spu} 的原 1688 链接和已保存备用链接均已失效。`);
      }
      return data;
    },
    async reserve(spu: string) {
      await mkdir(pendingDir, { recursive: true });
      try {
        await writeFile(pendingPath(spu), new Date().toISOString(), { flag: "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        throw new Error(`SPU ${spu} 的上次创建结果尚未确认，请先在 ShopMell 商品列表核查。`);
      }
    },
    async confirm(spu: string) {
      await rm(pendingPath(spu), { force: true });
    },
  };
}

export type ShopmellProductWriter = ReturnType<typeof createShopmellProductWriter>;

interface ShopmellFormComponent {
  productId?: unknown;
  formData: {
    isPod?: number;
    mainImageUri?: string;
    inventories: Array<{
      spec: string;
      sku: string;
      goodsVariantValueIds: string;
      costPrice?: number;
      imageUri?: string;
      weight?: number | undefined;
      length?: number | undefined;
      width?: number | undefined;
      height?: number | undefined;
    }>;
  };
  specifications: Array<{ parent: string; son: string[] }>;
  specList: Array<{ value: string; listLeaf: Array<{ id: number; name: string }> }>;
  selectOptions?: Array<Array<{ id: number; name: string }>>;
  variantValChange?: (index: number, values: string[]) => void;
  goodsVariantList(): Promise<boolean>;
  handler(): void;
  $nextTick(): Promise<void>;
  $refs: {
    productForm: {
      validate(
        callback?: (
          valid: boolean,
          invalidFields?: Record<string, Array<{ message?: string; field?: string }>>,
        ) => void,
      ): Promise<boolean> | void;
    };
  };
}

const shopmellProductListUrl = "https://erp.shopmell.com/#/product/list";
const shopmellForm = 'form.el-form:has(input[placeholder="SPU"])';

export function sanitizeShopmellSku(sku: string, spu: string, size: string): string {
  const prefix = `${spu}_`;
  const suffix = `_${size}`;
  if (!sku.startsWith(prefix) || !sku.endsWith(suffix) || sku.length <= prefix.length + suffix.length) {
    return sku;
  }
  const middle = sku.slice(prefix.length, sku.length - suffix.length);
  const halfWidth = middle.replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
  const sanitized = halfWidth
    .replace(/[^A-Za-z0-9_-]+/g, "")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${prefix}${sanitized || "spec"}${suffix}`;
}

export async function fillShopmellProductForm(page: Page, data: ShopmellCreationData) {
  await page.goto(shopmellProductListUrl, { waitUntil: "domcontentloaded" });
  await page.locator("button.el-button--primary").filter({ hasText: /^\s*添加\s*$/ }).click();
  const form = page.locator(shopmellForm);
  await form.waitFor({ state: "visible" });

  // Validate specs before uploading images so mismatched SKUs fail fast.
  const specError = await form.evaluate(async (node, skus) => {
    const component = (node.closest(".app-container") as (Element & { __vue__?: ShopmellFormComponent }) | null)?.__vue__;
    if (!component?.formData || component.productId || component.formData.isPod !== 0 ||
      typeof component.goodsVariantList !== "function" || typeof component.handler !== "function") {
      return "ShopMell 新建表单状态无法核验。";
    }
    if (!await component.goodsVariantList()) return "无法加载 ShopMell 商品规格。";
    const colorAxis = component.specList.find((axis) => axis.value === "颜色");
    const sizeAxis = component.specList.find((axis) => axis.value === "尺寸");
    if (!colorAxis || !sizeAxis) return "ShopMell 缺少颜色或尺寸规格。";
    const missingColors: string[] = [];
    const missingSizes: string[] = [];
    for (const sku of skus) {
      const exactColor = colorAxis.listLeaf.filter(({ name }) => name === sku.color);
      const trimmedColor = exactColor.length ? exactColor : colorAxis.listLeaf.filter(({ name }) => name.trim() === sku.color);
      const color = trimmedColor.length
        ? trimmedColor
        : colorAxis.listLeaf.filter(({ name }) => name.trim().toUpperCase() === sku.color.toUpperCase());
      if (color.length === 0 && !missingColors.includes(sku.color)) missingColors.push(sku.color);

      const exactSize = sizeAxis.listLeaf.filter(({ name }) => name === sku.size);
      const trimmedSize = exactSize.length ? exactSize : sizeAxis.listLeaf.filter(({ name }) => name.trim() === sku.size);
      const size = trimmedSize.length
        ? trimmedSize
        : sizeAxis.listLeaf.filter(({ name }) => name.trim().toUpperCase() === sku.size.toUpperCase());
      if (size.length === 0 && !missingSizes.includes(sku.size)) missingSizes.push(sku.size);
    }

    if ((missingColors.length > 0 || missingSizes.length > 0) && typeof component.variantValChange === "function") {
      for (const value of [...missingColors, ...missingSizes]) {
        if (value.includes("-") || value.length > 50) {
          return `ShopMell 规格选项「${value}」包含非法字符或超过 50 字符。`;
        }
      }
      component.specifications = [{ parent: "颜色", son: [] }, { parent: "尺寸", son: [] }];
      component.selectOptions = [colorAxis.listLeaf, sizeAxis.listLeaf];
      const pendingSpecs: Array<{ axisIndex: number; axisName: "颜色" | "尺寸"; value: string }> = [
        ...missingColors.map((value) => ({ axisIndex: 0, axisName: "颜色" as const, value })),
        ...missingSizes.map((value) => ({ axisIndex: 1, axisName: "尺寸" as const, value })),
      ];
      for (const { axisIndex, axisName, value } of pendingSpecs) {
        const axisBefore = component.specList.find((axis) => axis.value === axisName);
        if (!axisBefore) return "ShopMell 缺少颜色或尺寸规格。";
        const alreadyPresent = axisBefore.listLeaf.some(({ name }) => name.trim().toUpperCase() === value.toUpperCase());
        if (alreadyPresent) continue;
        component.selectOptions[axisIndex] = axisBefore.listLeaf;
        component.variantValChange(axisIndex, [value]);
        const deadline = Date.now() + 10_000;
        let created = false;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          const latestAxis = component.specList.find((axis) => axis.value === axisName);
          if (latestAxis?.listLeaf.some(({ name }) => name.trim().toUpperCase() === value.toUpperCase())) {
            created = true;
            break;
          }
        }
        if (!created) return `ShopMell 新增规格选项「${value}」超时。`;
      }
    }

    const latestColorAxis = component.specList.find((axis) => axis.value === "颜色");
    const latestSizeAxis = component.specList.find((axis) => axis.value === "尺寸");
    if (!latestColorAxis || !latestSizeAxis) return "ShopMell 缺少颜色或尺寸规格。";
    for (const sku of skus) {
      const exactColor = latestColorAxis.listLeaf.filter(({ name }) => name === sku.color);
      const trimmedColor = exactColor.length ? exactColor : latestColorAxis.listLeaf.filter(({ name }) => name.trim() === sku.color);
      const color = trimmedColor.length
        ? trimmedColor
        : latestColorAxis.listLeaf.filter(({ name }) => name.trim().toUpperCase() === sku.color.toUpperCase());
      const exactSize = latestSizeAxis.listLeaf.filter(({ name }) => name === sku.size);
      const trimmedSize = exactSize.length ? exactSize : latestSizeAxis.listLeaf.filter(({ name }) => name.trim() === sku.size);
      const size = trimmedSize.length
        ? trimmedSize
        : latestSizeAxis.listLeaf.filter(({ name }) => name.trim().toUpperCase() === sku.size.toUpperCase());
      if (color.length !== 1 || size.length !== 1 || !color[0] || !size[0]) {
        return `ShopMell 缺少唯一的规格选项 ${sku.color} / ${sku.size}。`;
      }
    }
    return "";
  }, data.skus);
  if (specError) throw new Error(specError);

  const imageUris = new Map<string, string>();
  const uploadedImages = new Map<string, string>();
  const readMainImageUri = () => form.evaluate((node) => {
    const component = (node.closest(".app-container") as (Element & { __vue__?: ShopmellFormComponent }) | null)?.__vue__;
    return component?.formData?.mainImageUri ?? "";
  });
  const upload = async (file: ImageFile) => {
    const hash = createHash("sha256").update(file.buffer).digest("hex");
    const existing = uploadedImages.get(hash);
    if (existing) return existing;
    const previous = await readMainImageUri();
    await form.locator(".el-form-item").filter({ has: page.locator("label").filter({ hasText: /^\s*图片\s*$/ }) })
      .getByRole("button", { name: /^(添加|编辑)$/ }).click();
    const dialog = page.getByRole("dialog", { name: "添加/选取商品图片" });
    if (previous) await dialog.getByRole("button", { name: "移除", exact: true }).click();
    await dialog.locator("input[type=file]").setInputFiles(file);
    await dialog.locator(".tip").filter({ hasText: /\b1\s*\/\s*1\b/ })
      .waitFor({ state: "visible", timeout: 15_000 }).catch(async () => {
        const status = await dialog.locator(".tip").innerText({ timeout: 1_000 }).catch(() => "无状态反馈");
        throw new Error(`ShopMell 未确认商品图片已选中（${status.trim()}）。`);
      });
    await dialog.getByRole("button", { name: /^确\s*定$/ }).click({ timeout: 15_000 });
    await dialog.waitFor({ state: "hidden", timeout: 15_000 });
    const uri = await readMainImageUri();
    if (!uri || uri === previous) throw new Error("ShopMell 未确认商品图片上传完成。");
    uploadedImages.set(hash, uri);
    return uri;
  };
  for (const [ref, image] of data.skuImages) imageUris.set(ref, await upload(image));
  const mainUri = await upload(data.mainImage);

  const error = await form.evaluate(async (node, product) => {
    const component = (node.closest(".app-container") as (Element & { __vue__?: ShopmellFormComponent }) | null)?.__vue__;
    if (!component?.formData || component.productId || component.formData.isPod !== 0 ||
      typeof component.goodsVariantList !== "function" || typeof component.handler !== "function") {
      return "ShopMell 新建表单状态无法核验。";
    }
    if (!component.specList?.some((axis) => axis.value === "颜色") || !component.specList?.some((axis) => axis.value === "尺寸")) {
      if (!await component.goodsVariantList()) return "无法加载 ShopMell 商品规格。";
    }
    const colorAxis = component.specList.find((axis) => axis.value === "颜色");
    const sizeAxis = component.specList.find((axis) => axis.value === "尺寸");
    if (!colorAxis || !sizeAxis) return "ShopMell 缺少颜色或尺寸规格。";
    const bySpec = new Map<string, typeof product.skus[number]>();
    const colors = new Set<string>();
    const sizes = new Set<string>();
    for (const sku of product.skus) {
      const exactColor = colorAxis.listLeaf.filter(({ name }) => name === sku.color);
      const trimmedColor = exactColor.length ? exactColor : colorAxis.listLeaf.filter(({ name }) => name.trim() === sku.color);
      const color = trimmedColor.length
        ? trimmedColor
        : colorAxis.listLeaf.filter(({ name }) => name.trim().toUpperCase() === sku.color.toUpperCase());
      const exactSize = sizeAxis.listLeaf.filter(({ name }) => name === sku.size);
      const trimmedSize = exactSize.length ? exactSize : sizeAxis.listLeaf.filter(({ name }) => name.trim() === sku.size);
      const size = trimmedSize.length
        ? trimmedSize
        : sizeAxis.listLeaf.filter(({ name }) => name.trim().toUpperCase() === sku.size.toUpperCase());
      const [selectedColor] = color;
      const [selectedSize] = size;
      if (color.length !== 1 || size.length !== 1 || !selectedColor || !selectedSize) {
        return `ShopMell 缺少唯一的规格选项 ${sku.color} / ${sku.size}。`;
      }
      colors.add(selectedColor.name);
      sizes.add(selectedSize.name);
      bySpec.set(`${selectedColor.id},${selectedSize.id}`, sku);
    }
    component.formData = Object.assign({}, component.formData, {
      name: product.title,
      englishName: product.englishTitle,
      spu: product.spu,
      mainImageUri: product.mainUri,
      alibabaOfferUrl: product.url,
      declareChineseName: product.title,
      declareEnglishName: product.englishTitle,
      declareValue: "5",
      declareWeight: "0.22",
      isSpec: 1,
    });
    component.specifications = [{ parent: "颜色", son: [...colors] }, { parent: "尺寸", son: [...sizes] }];
    component.handler();
    const rows = component.formData.inventories.filter((row) => bySpec.has(row.goodsVariantValueIds));
    if (rows.length !== product.skus.length || new Set(rows.map(({ sku }) => sku)).size !== rows.length ||
      rows.some(({ sku, goodsVariantValueIds }) => !sku.startsWith(`${product.spu}_`) ||
        !sku.endsWith(`_${bySpec.get(goodsVariantValueIds)?.size}`))) {
      return "ShopMell 生成的 SKU 与来源颜色尺码组合不一致。";
    }
    const usedSkus = new Set<string>();
    const sanitizeSku = (rawSku: string, spu: string, size: string) => {
      const prefix = `${spu}_`;
      const suffix = `_${size}`;
      const middle = rawSku.slice(prefix.length, rawSku.length - suffix.length);
      const halfWidth = middle.replace(/[\uFF01-\uFF5E]/g, (ch) =>
        String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
      );
      const base =
        halfWidth
          .replace(/[^A-Za-z0-9_-]+/g, "")
          .replace(/_+/g, "_")
          .replace(/^_+|_+$/g, "") || "spec";
      let candidate = `${prefix}${base}${suffix}`;
      let seq = 2;
      while (usedSkus.has(candidate)) {
        candidate = `${prefix}${base}_${seq}${suffix}`;
        seq += 1;
      }
      usedSkus.add(candidate);
      return candidate;
    };
    component.formData.inventories = rows.map((row) => {
      const sku = bySpec.get(row.goodsVariantValueIds)!;
      return {
        ...row,
        sku: sanitizeSku(row.sku, product.spu, sku.size),
        costPrice: product.costPrice,
        imageUri: (sku.imageRef && product.imageUris[sku.imageRef]) || product.mainUri,
        weight: sku.weight,
        length: sku.length,
        width: sku.width,
        height: sku.height,
      };
    });
    await component.$nextTick();
    type InvalidFields = Record<string, Array<{ message?: string; field?: string }>>;
    let invalidFields: InvalidFields | undefined;
    const valid = await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean, fields?: InvalidFields) => {
        if (settled) return;
        settled = true;
        invalidFields = fields;
        resolve(Boolean(ok));
      };
      try {
        const result = component.$refs.productForm.validate((ok, fields) => finish(ok, fields));
        if (result && typeof (result as Promise<boolean>).then === "function") {
          void (result as Promise<boolean>).then(
            (ok) => finish(ok),
            () => finish(false),
          );
        }
      } catch {
        finish(false);
      }
    });
    if (valid) return "";
    await component.$nextTick();
    const reasons: string[] = [];
    const seen = new Set<string>();
    const addReason = (text: string) => {
      const cleaned = text.trim();
      if (!cleaned || seen.has(cleaned) || reasons.length >= 8) return;
      seen.add(cleaned);
      reasons.push(cleaned);
    };
    if (invalidFields && typeof invalidFields === "object") {
      for (const [field, entries] of Object.entries(invalidFields)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          const message = typeof entry?.message === "string" ? entry.message.trim() : "";
          const fieldName = typeof entry?.field === "string" ? entry.field.trim() : field;
          if (message) addReason(`${fieldName}: ${message}`);
          else if (fieldName) addReason(fieldName);
        }
      }
    }
    const domErrors = node.querySelectorAll?.(".el-form-item__error") ?? [];
    for (const el of Array.from(domErrors)) {
      const text = (el.textContent ?? "").trim();
      if (text) addReason(text);
    }
    return reasons.length > 0 ? `ShopMell 商品表单校验失败：${reasons.join("；")}` : "ShopMell 商品表单校验失败。";
  }, {
    spu: data.spu, title: data.title, englishTitle: data.englishTitle, url: data.url,
    costPrice: data.costPrice, skus: data.skus, mainUri, imageUris: Object.fromEntries(imageUris),
  });
  if (error) throw new Error(error);
}
