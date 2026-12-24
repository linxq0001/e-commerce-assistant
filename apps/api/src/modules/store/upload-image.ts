import sharp from "sharp";
import { StoreRequestError } from "./errors.js";

export async function prepareUploadImage(input: Buffer, type: number) {
  const invalid = (reason: string) => new StoreRequestError("invalid_request", reason, 422);
  const image = sharp(input, { limitInputPixels: 32_000_000, failOn: "warning" });
  const metadata = await image.metadata().catch(() => undefined);
  if (!metadata || (metadata.pages ?? 1) > 1 || !["jpeg", "png", "webp"].includes(metadata.format ?? "")) {
    throw invalid("无法读取静态图片，请换用 JPG 或 PNG。");
  }
  const { width, height } = metadata.autoOrient;
  const limit = 3 * 1024 * 1024;
  const minEdge = 900;
  const maxEdge = 2200;
  const portrait = (type === 1 || type === 2) && width === 1340 && height === 1785;
  const longest = Math.max(width, height);
  const square = Math.max(minEdge, longest);
  if (type === 6 && (width !== 80 || height !== 80)) throw invalid("色块图必须是 80×80 像素。");
  if (type !== 6 && square > maxEdge) throw invalid("图片超过 2200 像素，请替换。");
  const scaleToMin = type !== 6 && !portrait && longest < minEdge;
  const pad = type !== 6 && !portrait && (scaleToMin ? width !== height : width !== square || height !== square);
  if (!scaleToMin && !pad && input.length <= limit && metadata.format !== "webp" && (metadata.orientation ?? 1) === 1) {
    await image.stats().catch(() => {
      throw invalid("图片已损坏，请替换。");
    });
    return { data: input, extension: metadata.format === "jpeg" ? "jpg" : "png" };
  }
  image.autoOrient();
  if (scaleToMin) {
    image.resize({ width: minEdge, height: minEdge, fit: "contain", background: "white" });
  } else if (pad) {
    const left = Math.floor((square - width) / 2);
    const top = Math.floor((square - height) / 2);
    image.extend({
      top,
      left,
      right: square - width - left,
      bottom: square - height - top,
      background: "white",
    });
  }
  const data = await image
    .clone()
    .png({ compressionLevel: 9 })
    .toBuffer()
    .catch(() => {
      throw invalid("图片解码失败，请替换。");
    });
  if (data.length <= limit) return { data, extension: "png" };
  for (const quality of [92, 85, 78, 70]) {
    const jpg = await image
      .clone()
      .flatten({ background: "white" })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer()
      .catch(() => {
        throw invalid("图片解码失败，请替换。");
      });
    if (jpg.length <= limit) return { data: jpg, extension: "jpg" };
  }
  throw invalid("压缩处理后仍超过 3 MB，请替换图片。");
}
