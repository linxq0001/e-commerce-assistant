export function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field.trim());
      field = "";
    } else if (char === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else if (char === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

export function parseCsvObjects(rawText: string): Array<Record<string, string>> {
  const rows = parseCsvRows(rawText);
  if (rows.length < 2) return [];
  const headers = rows[0]!.map((header) => header.trim());
  const objects: Array<Record<string, string>> = [];
  for (let i = 1; i < rows.length; i += 1) {
    const cells = rows[i]!;
    const record: Record<string, string> = {};
    for (let col = 0; col < headers.length; col += 1) {
      const header = headers[col];
      if (!header) continue;
      record[header] = (cells[col] ?? "").trim();
    }
    objects.push(record);
  }
  return objects;
}

/**
 * Parses numeric ranges like "10,000-25,000" or "250,000+" or plain numbers into a midpoint.
 * Returns null when unparseable — never guesses or fabricates numbers.
 */
export function parseNumberOrRangeMid(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[$,¥€£\s]/g, "").replace(/,/g, "").trim();
  if (!cleaned) return null;

  const rangeMatch = /^(-?\d+(?:\.\d+)?)\s*[-~–—]\s*(-?\d+(?:\.\d+)?)$/.exec(cleaned);
  if (rangeMatch) {
    const low = Number(rangeMatch[1]);
    const high = Number(rangeMatch[2]);
    if (Number.isFinite(low) && Number.isFinite(high)) {
      return Number(((low + high) / 2).toFixed(2));
    }
  }

  const plusMatch = /^(\d+(?:\.\d+)?)\+$/.exec(cleaned);
  if (plusMatch) {
    const base = Number(plusMatch[1]);
    return Number.isFinite(base) ? base : null;
  }

  const suffixMatch = /^(-?\d+(?:\.\d+)?)([kKmMwW])$/.exec(cleaned);
  if (suffixMatch) {
    const base = Number(suffixMatch[1]);
    const unit = suffixMatch[2]!.toLowerCase();
    const factor = unit === "k" ? 1_000 : unit === "w" ? 10_000 : 1_000_000;
    return Number.isFinite(base) ? Number((base * factor).toFixed(2)) : null;
  }

  const plain = Number(cleaned);
  return Number.isFinite(plain) ? plain : null;
}

export function parsePercentValue(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[%\s,+]/g, "").trim();
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}
