/** Try the original image before the listing-card thumbnail, when its URL is known. */
export function sheinImageUrls(imageUrl: string): string[] {
  let url: URL;
  try { url = new URL(imageUrl); }
  catch { return [imageUrl]; }
  if (url.hostname !== "img.ltwebstatic.com" || url.search || !["https:", "http:"].includes(url.protocol)) {
    return [imageUrl];
  }
  const original = url.pathname.replace(/(?:_square)?_thumbnail_\d+x\d+(?=\.(?:jpe?g|png|webp)$)/i, "");
  if (original === url.pathname) return [imageUrl];
  url.pathname = original;
  return [url.toString(), imageUrl];
}
