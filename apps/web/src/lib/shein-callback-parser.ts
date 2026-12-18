export interface ParsedSheinCallbackInput {
  tempToken: string;
  state?: string;
  storeId?: string;
}

export function extractStoreIdFromState(state: string | null | undefined): string | undefined {
  const trimmed = state?.trim();
  if (!trimmed) return undefined;
  const match = /^store:([A-Za-z0-9_-]+)$/.exec(trimmed);
  return match?.[1];
}

export function parseSheinCallbackInput(rawInput: string): ParsedSheinCallbackInput | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const tokenFromQuery = url.searchParams.get("tempToken")?.trim()
        || url.searchParams.get("temp_token")?.trim();
      const stateFromQuery = url.searchParams.get("state")?.trim() || undefined;
      if (tokenFromQuery) {
        const storeId = extractStoreIdFromState(stateFromQuery);
        return {
          tempToken: tokenFromQuery,
          ...(stateFromQuery ? { state: stateFromQuery } : {}),
          ...(storeId ? { storeId } : {}),
        };
      }
      const hashQueryIndex = url.hash.indexOf("?");
      if (hashQueryIndex >= 0) {
        const hashParams = new URLSearchParams(url.hash.slice(hashQueryIndex + 1));
        const tokenFromHash = hashParams.get("tempToken")?.trim()
          || hashParams.get("temp_token")?.trim();
        const stateFromHash = hashParams.get("state")?.trim() || undefined;
        if (tokenFromHash) {
          const storeId = extractStoreIdFromState(stateFromHash);
          return {
            tempToken: tokenFromHash,
            ...(stateFromHash ? { state: stateFromHash } : {}),
            ...(storeId ? { storeId } : {}),
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  const cleaned = trimmed.replace(/^\?/, "");
  if (cleaned.includes("=") || cleaned.includes("&")) {
    const params = new URLSearchParams(cleaned);
    const explicitToken = params.get("tempToken")?.trim() || params.get("temp_token")?.trim();
    const state = params.get("state")?.trim() || undefined;
    if (explicitToken) {
      const storeId = extractStoreIdFromState(state);
      return {
        tempToken: explicitToken,
        ...(state ? { state } : {}),
        ...(storeId ? { storeId } : {}),
      };
    }
    const firstPart = cleaned.split("&")[0]?.trim() ?? "";
    if (firstPart && !firstPart.includes("=")) {
      const storeId = extractStoreIdFromState(state);
      return {
        tempToken: firstPart,
        ...(state ? { state } : {}),
        ...(storeId ? { storeId } : {}),
      };
    }
    return null;
  }

  return { tempToken: cleaned };
}
