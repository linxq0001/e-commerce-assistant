import type { SourcePlatform } from "./browser-session.js";

export interface NormalizedSourceUrl {
  platform: SourcePlatform;
  kind: "detail" | "list";
  canonicalUrl: string;
  productId?: string;
}

export function normalizeSourceUrl(
  input: string,
  expectedKind?: "detail" | "list",
): NormalizedSourceUrl | undefined {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return undefined;
  }
  url.protocol = "https:";
  url.hash = "";
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  if (["keyword", "keywords", "search", "searchText", "q"].some((key) => url.searchParams.has(key))) {
    return undefined;
  }

  let result: NormalizedSourceUrl | undefined;
  if (host === "1688.com" || host.endsWith(".1688.com")) {
    if (host.startsWith("search.")) return undefined;
    const productId = /\/offer\/(\d+)\.html/i.exec(path)?.[1];
    result = productId
      ? {
          platform: "1688",
          kind: "detail",
          productId,
          canonicalUrl: `https://detail.1688.com/offer/${productId}.html`,
        }
      : host === "qr.1688.com" && path.startsWith("/s/")
        ? { platform: "1688", kind: "detail", canonicalUrl: url.toString() }
      : is1688List(host, path)
        ? { platform: "1688", kind: "list", canonicalUrl: url.toString() }
        : undefined;
  } else if (host === "shein.top") {
    result = { platform: "shein", kind: "detail", canonicalUrl: url.toString() };
  } else if (host === "shein.com" || host.endsWith(".shein.com")) {
    if (/\/pdsearch\//i.test(path) || url.searchParams.has("search")) return undefined;
    const productId = /(?:-p-|\/product-p-)(\d+)(?:\.html)?/i.exec(path)?.[1];
    result = productId
      ? {
          platform: "shein",
          kind: "detail",
          productId,
          canonicalUrl: `https://${host}/product-p-${productId}.html`,
        }
      : /(?:-c-\d+\.html|\/store\/|\/category\/)/i.test(path)
        ? { platform: "shein", kind: "list", canonicalUrl: url.toString() }
        : undefined;
  } else if (
    host === "aliexpress.com" ||
    host.endsWith(".aliexpress.com")
  ) {
    if (/\/(?:w\/wholesale-|wholesale)/i.test(path)) return undefined;
    const productId = /\/item\/(\d+)\.html/i.exec(path)?.[1];
    result = productId
      ? {
          platform: "aliexpress",
          kind: "detail",
          productId,
          canonicalUrl: `https://www.aliexpress.com/item/${productId}.html`,
        }
      : host === "a.aliexpress.com" && path.startsWith("/_")
        ? { platform: "aliexpress", kind: "detail", canonicalUrl: url.toString() }
      : /(?:\.aliexpress\.com\/store\/|\/store\/|\/category\/)/i.test(
            `${host}${path}`,
          )
        ? { platform: "aliexpress", kind: "list", canonicalUrl: url.toString() }
        : undefined;
  }

  if (result?.kind === "detail") {
    url.search = "";
  }

  return result && (!expectedKind || result.kind === expectedKind)
    ? result
    : undefined;
}

function is1688List(host: string, path: string): boolean {
  return (
    host !== "detail.1688.com" &&
    /(?:offerlist|page\/offerlist|\/category\/|\/shop\/)/i.test(path)
  );
}
