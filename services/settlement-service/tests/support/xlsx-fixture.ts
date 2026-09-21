import { strToU8, zipSync } from "fflate";

export type FixtureCell = string | number | null;

/**
 * 生成一个最小的单表 xlsx。`sharedStrings` 为真时用共享字符串表（WPS 的写法），
 * 否则用内联字符串（SHEIN 导出的写法），两种写法解析器都要能读。
 */
export function buildWorkbook(rows: FixtureCell[][], options: { sharedStrings?: boolean } = {}): Uint8Array {
  const shared: string[] = [];
  const indexOf = (value: string) => {
    const existing = shared.indexOf(value);
    if (existing !== -1) return existing;
    shared.push(value);
    return shared.length - 1;
  };

  const sheetRows = rows.map((row, rowIndex) => {
    const cells = row.map((cell, columnIndex) => {
      const reference = `${columnName(columnIndex)}${rowIndex + 1}`;
      if (cell === null) return "";
      if (typeof cell === "number") return `<c r="${reference}"><v>${cell}</v></c>`;
      return options.sharedStrings
        ? `<c r="${reference}" t="s"><v>${indexOf(cell)}</v></c>`
        : `<c r="${reference}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`;
    }).join("");
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join("");

  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
      `</Types>`,
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<sheetData>${sheetRows}</sheetData></worksheet>`,
    ),
  };
  if (options.sharedStrings) {
    const items = shared.map((value) => `<si><t>${escapeXml(value)}</t></si>`).join("");
    files["xl/sharedStrings.xml"] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
      `count="${shared.length}" uniqueCount="${shared.length}">${items}</sst>`,
    );
  }
  // 固定 zip 时间戳，保证同一份夹具内容每次生成的字节完全一致（导入幂等按内容摘要判断）。
  return zipSync(files, { mtime: new Date("2026-01-01T00:00:00Z") });
}

function columnName(index: number): string {
  let name = "";
  let value = index + 1;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
