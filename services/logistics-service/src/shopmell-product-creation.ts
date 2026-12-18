import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { createShopmellColorAiMatcher, readShopmellBindAiConfig, translateShopmellTitle, type ShopmellColorAiMatcher } from "./shopmell-bind-ai.js";
import { matchShopmellCandidate, normalizeSize, type ParsedOrderItemSpec } from "./shopmell-product-matcher.js";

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

interface SelectionPriceItem {
  decision?: string;
  input?: { productCode?: string; supplierProductUrl?: string; supplierPriceCny?: number };
  backupSupplierProductUrls?: string[];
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

export function createShopmellProductWriter(dataDir: string, env = process.env) {
  const collectionUrl = env.COLLECTION_SERVICE_URL?.trim().replace(/\/$/, "");
  const collectionToken = env.COLLECTION_SERVICE_TOKEN?.trim();
  const selectionUrl = env.SELECTION_SERVICE_URL?.trim().replace(/\/$/, "");
  const selectionToken = env.SELECTION_SERVICE_TOKEN?.trim();
  const aiConfig = readShopmellBindAiConfig(env);
  const aiMatcher = aiConfig ? createShopmellColorAiMatcher(aiConfig) : undefined;
  const pendingDir = join(dataDir, "shopmell-creation-pending");
  const pendingPath = (spu: string) => join(pendingDir, `${spu}.pending`);

  const readSelection = async (offer: CollectedOffer) => {
    const code = offer.source.productId;
    const offerId = purchaseOfferId(offer.source.canonicalUrl);
    if (!offerId) return undefined;
    if (!selectionUrl || !selectionToken) throw new Error("未配置选品服务连接，无法查询人民币供货价。");
    const limit = 200;
    const query = new URLSearchParams({ productCode: code, limit: String(limit) });
    const response = await fetch(`${selectionUrl}/v1/product-selections?${query}`, {
      headers: { authorization: `Bearer ${selectionToken}` },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    if (!response?.ok) throw new Error("无法从选品服务查询人民币供货价。");
    const result = await response.json() as { items: SelectionPriceItem[]; page: { total: number } };
    if (result.page.total > limit) throw new Error(`SPU ${code} 的选品查询结果过多，无法核实唯一供货价。`);
    const matches = result.items.filter(({ decision, input }) => decision === "selected" &&
      input?.productCode === code && purchaseOfferId(input.supplierProductUrl ?? "") === offerId);
    return matches.length === 1 ? matches[0] : undefined;
  };

  return {
    async prepare(order: ParsedOrderItemSpec) {
      if (!collectionUrl || !collectionToken) throw new Error("未配置采集服务连接，无法创建 ShopMell 商品。");
      const read = async (path: string, stage: string, missingMedia = false) => {
        const response = await fetch(`${collectionUrl}${path}`, {
          headers: { authorization: `Bearer ${collectionToken}` },
          signal: AbortSignal.timeout(10_000),
        }).catch(() => undefined);
        if (missingMedia && response?.status === 404) throw new CollectedMediaMissingError();
        if (!response?.ok) throw new Error(`无法读取采集服务的${stage}（${response ? `HTTP ${response.status}` : "连接失败"}）。`);
        return response;
      };
      const query = new URLSearchParams({ platform: "1688", platformProductId: order.spu, archived: "false", limit: "2" });
      const list = await read(`/v1/shared-products?${query}`, "商品列表");
      const { items } = await list.json() as { items: Array<{ sourceProductId: string }> };
      const [item] = items;
      if (items.length !== 1 || !item) throw new Error(`找不到唯一的 1688 采集商品 ${order.spu}。`);
      const path = `/v1/shared-products/${encodeURIComponent(item.sourceProductId)}`;
      const offer = await (await read(path, "商品详情")).json() as CollectedOffer;
      let selection: Promise<SelectionPriceItem | undefined> | undefined;
      const selected = () => (selection ??= readSelection(offer));
      const data = await prepareShopmellCreationData(offer, order, async (image) => {
        const response = await read(`${path}/assets?${new URLSearchParams({ ref: image.resourceRef })}`, "商品图片", true);
        const extension = image.mimeType === "image/jpeg" ? "jpg" : image.mimeType.split("/")[1];
        return {
          name: `${image.resourceId}.${extension}`, mimeType: image.mimeType,
          buffer: Buffer.from(await response.arrayBuffer()),
        };
      }, translateShopmellTitle, { readSelectionPrice: async () => (await selected())?.input?.supplierPriceCny, aiMatcher });

      const record = await selected().catch(() => undefined);
      const backups = record?.backupSupplierProductUrls?.filter((link) => Boolean(purchaseOfferId(link)) &&
        purchaseOfferId(link) !== purchaseOfferId(data.url)) ?? [];
      if (backups.length > 0 && await supplierLinkUnavailable(data.url)) {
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
  $refs: { productForm: { validate(): Promise<boolean> } };
}

const shopmellProductListUrl = "https://erp.shopmell.com/#/product/list";
const shopmellForm = 'form.el-form:has(input[placeholder="SPU"])';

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
    component.formData.inventories = rows.map((row) => {
      const sku = bySpec.get(row.goodsVariantValueIds)!;
      return {
        ...row,
        costPrice: product.costPrice,
        imageUri: (sku.imageRef && product.imageUris[sku.imageRef]) || product.mainUri,
        weight: sku.weight,
        length: sku.length,
        width: sku.width,
        height: sku.height,
      };
    });
    await component.$nextTick();
    return await component.$refs.productForm.validate().catch(() => false) ? "" : "ShopMell 商品表单校验失败。";
  }, {
    spu: data.spu, title: data.title, englishTitle: data.englishTitle, url: data.url,
    costPrice: data.costPrice, skus: data.skus, mainUri, imageUris: Object.fromEntries(imageUris),
  });
  if (error) throw new Error(error);
}
