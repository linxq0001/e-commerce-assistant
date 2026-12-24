import { strFromU8, unzipSync } from "fflate";
import { readFirstSheet, type Cell as LegacyXlsCell } from "xls-reader";
import { SettlementRequestError } from "./errors.js";

export type SheetCell = string | number | boolean | null;
export type SheetRow = SheetCell[];

export function readFirstWorksheetRows(bytes: Uint8Array): SheetRow[] {
  if (isLegacyXls(bytes)) return readLegacyXlsRows(bytes);
  const files = unzipWorkbook(bytes);
  const worksheet = readWorksheetXml(files);
  if (!worksheet) {
    throw new SettlementRequestError(
      "unsupported_file",
      "The workbook does not contain a worksheet.",
      400,
    );
  }
  const sharedStrings = readSharedStrings(files);
  return readSheetRows(worksheet, sharedStrings);
}

function isLegacyXls(bytes: Uint8Array): boolean {
  const signature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  return signature.every((value, index) => bytes[index] === value);
}

function readLegacyXlsRows(bytes: Uint8Array): SheetRow[] {
  try {
    const sheet = readFirstSheet(bytes);
    if (!sheet) {
      throw new SettlementRequestError(
        "unsupported_file",
        "The workbook does not contain a worksheet.",
        400,
      );
    }
    return sheet.rows.map((row) => row.map(readLegacyXlsCell));
  } catch (error) {
    if (error instanceof SettlementRequestError) throw error;
    throw new SettlementRequestError(
      "unsupported_file",
      "The file is not a readable legacy Excel workbook.",
      400,
    );
  }
}

function readLegacyXlsCell(cell: LegacyXlsCell): SheetCell {
  if (
    cell === null
    || typeof cell === "string"
    || typeof cell === "number"
    || typeof cell === "boolean"
  ) {
    return cell;
  }
  if (cell instanceof Date) {
    const iso = cell.toISOString();
    return iso.endsWith("T00:00:00.000Z")
      ? iso.slice(0, 10)
      : `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
  }
  return String(cell);
}

function unzipWorkbook(bytes: Uint8Array): Record<string, Uint8Array> {
  try {
    return unzipSync(bytes);
  } catch {
    throw new SettlementRequestError(
      "unsupported_file",
      "The file is not a readable xlsx workbook.",
      400,
    );
  }
}

function readSharedStrings(files: Record<string, Uint8Array>): string[] {
  const entry = files["xl/sharedStrings.xml"];
  if (!entry) return [];
  const xml = strFromU8(entry);
  const strings: string[] = [];
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) {
    strings.push(readTextRuns(match[1] ?? ""));
  }
  return strings;
}

function readWorksheetXml(files: Record<string, Uint8Array>): string | undefined {
  const relationshipTarget = readFirstSheetTarget(files);
  const candidates = [
    relationshipTarget,
    "xl/worksheets/sheet1.xml",
    ...Object.keys(files)
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
      .sort(),
  ].filter((name): name is string => Boolean(name));
  for (const name of candidates) {
    const entry = files[name];
    if (entry) return strFromU8(entry);
  }
  return undefined;
}

function readFirstSheetTarget(files: Record<string, Uint8Array>): string | undefined {
  const workbook = files["xl/workbook.xml"];
  const relationships = files["xl/_rels/workbook.xml.rels"];
  if (!workbook || !relationships) return undefined;
  const sheetTag = /<sheet\b[^>]*\/?>/.exec(strFromU8(workbook))?.[0];
  const relationId = sheetTag ? readAttribute(sheetTag, "r:id") : undefined;
  if (!relationId) return undefined;
  for (const match of strFromU8(relationships).matchAll(/<Relationship\b[^>]*\/?>/g)) {
    if (readAttribute(match[0], "Id") !== relationId) continue;
    const target = readAttribute(match[0], "Target");
    if (!target) return undefined;
    return target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
  }
  return undefined;
}

function readSheetRows(xml: string, sharedStrings: string[]): SheetRow[] {
  const sheetDataIndex = xml.indexOf("<sheetData>");
  const sheetData = sheetDataIndex === -1 ? xml : xml.slice(sheetDataIndex);
  const rows: SheetRow[] = [];
  for (const rowMatch of sheetData.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNumber = Number(readAttribute(rowMatch[1] ?? "", "r") ?? rows.length + 1);
    const target = Math.max(1, rowNumber) - 1;
    rows[target] = readRowCells(rowMatch[2] ?? "", sharedStrings);
  }
  for (let index = 0; index < rows.length; index += 1) rows[index] ??= [];
  return rows;
}

function readRowCells(rowXml: string, sharedStrings: string[]): SheetRow {
  const cells: SheetRow = [];
  let position = 0;
  for (const cellMatch of rowXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attributes = cellMatch[1] ?? "";
    const reference = readAttribute(attributes, "r");
    const columnIndex = reference ? readColumnIndex(reference) : position;
    position = columnIndex + 1;
    cells[columnIndex] = readCellValue(attributes, cellMatch[2] ?? "", sharedStrings);
  }
  for (let index = 0; index < cells.length; index += 1) cells[index] ??= null;
  return cells;
}

function readCellValue(
  attributes: string,
  cellXml: string,
  sharedStrings: string[],
): SheetCell {
  const type = readAttribute(attributes, "t") ?? "n";
  if (type === "inlineStr") {
    const text = readTextRuns(cellXml);
    return text === "" ? null : text;
  }
  const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cellXml)?.[1];
  if (raw === undefined) return null;
  const value = decodeXmlEntities(raw);
  if (type === "s") {
    const index = Number(value);
    return Number.isInteger(index) ? (sharedStrings[index] ?? null) : null;
  }
  if (type === "b") return value === "1" || value.toLowerCase() === "true";
  if (type === "str") return value === "" ? null : value;
  const numeric = Number(value);
  return value !== "" && Number.isFinite(numeric) ? numeric : value === "" ? null : value;
}

function readTextRuns(xml: string): string {
  let text = "";
  for (const match of xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
    text += decodeXmlEntities(match[1] ?? "");
  }
  return text;
}

function readAttribute(attributes: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s)${name.replace(/[:]/g, "\\:")}="([^"]*)"`);
  const raw = pattern.exec(attributes)?.[1];
  return raw === undefined ? undefined : decodeXmlEntities(raw);
}

function readColumnIndex(reference: string): number {
  const letters = /^([A-Z]+)/.exec(reference)?.[1] ?? "A";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return '"';
    if (entity === "apos") return "'";
    return match;
  });
}
