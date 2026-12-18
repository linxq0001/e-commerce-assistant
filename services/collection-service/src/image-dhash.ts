import type { Page } from "playwright-core";

/**
 * 根据 9x8 灰度亮度网格计算 64 位 dHash（16 位十六进制字符串）。
 */
export function computeDHashFromGrid(luminance9x8: readonly number[]): string | null {
  if (luminance9x8.length !== 72) return null;
  let bits = 0n;
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const left = luminance9x8[row * 9 + col] ?? 0;
      const right = luminance9x8[row * 9 + col + 1] ?? 0;
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, "0");
}

/**
 * 计算两个 64 位十六进制 dHash 的汉明距离（0..64）。
 */
export function hammingDistanceHex64(a: string, b: string): number {
  if (!/^[0-9a-f]{16}$/i.test(a) || !/^[0-9a-f]{16}$/i.test(b)) {
    return Number.POSITIVE_INFINITY;
  }
  let diff = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (diff > 0n) {
    diff &= diff - 1n;
    count += 1;
  }
  return count;
}

/**
 * 利用当前浏览器页面请求图片并在离屏 Canvas 中缩放到 9x8 提取灰度网格计算 dHash。
 * 通过 page.request.get 转 Data URL 绕开外站图片 CORS 对 Canvas getImageData 的限制。
 */
export async function computeImageDHashViaPage(
  page: Page,
  imageUrl: string,
): Promise<string | null> {
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return null;
  try {
    const response = await page.request.get(imageUrl, { timeout: 10_000, maxRetries: 1 });
    if (!response.ok()) return null;
    const mimeType = (response.headers()["content-type"]?.split(";")[0] ?? "image/jpeg").trim();
    if (!mimeType.startsWith("image/")) return null;
    const body = await response.body();
    if (body.byteLength === 0 || body.byteLength > 10 * 1024 * 1024) return null;
    const dataUrl = `data:${mimeType};base64,${Buffer.from(body).toString("base64")}`;
    const grid = await page.evaluate(`(async () => {
      const src = ${JSON.stringify(dataUrl)};
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("image-decode-failed"));
        img.src = src;
      });
      const canvas = document.createElement("canvas");
      canvas.width = 9;
      canvas.height = 8;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, 9, 8);
      const { data } = ctx.getImageData(0, 0, 9, 8);
      const luminance = [];
      for (let idx = 0; idx < data.length; idx += 4) {
        const r = data[idx] ?? 0;
        const g = data[idx + 1] ?? 0;
        const b = data[idx + 2] ?? 0;
        luminance.push(0.299 * r + 0.587 * g + 0.114 * b);
      }
      return luminance;
    })()`);
    if (!Array.isArray(grid)) return null;
    return computeDHashFromGrid(grid);
  } catch {
    return null;
  }
}
