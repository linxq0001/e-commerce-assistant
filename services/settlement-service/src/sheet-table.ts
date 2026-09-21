import type { SheetCell, SheetRow } from "./xlsx.js";
import { SettlementRequestError } from "./settlement-errors.js";

export interface SheetTable {
  header: string[];
  rows: SheetRow[];
}

/**
 * 导出表格的表头可能占两行：上一行是分组标题，下一行才是列名；分组内的列
 * （例如省份、城市）只在分组行上有名字。这里用两张表合并出列名。
 */
export function readSheetTable(rows: SheetRow[], requiredHeaders: string[]): SheetTable {
  for (let index = 0; index < Math.min(rows.length, 5); index += 1) {
    const cells = rows[index] ?? [];
    const texts = cells.map((cell) => text(cell));
    if (!requiredHeaders.every((name) => texts.includes(name))) continue;
    const previous = index > 0 ? rows[index - 1] ?? [] : [];
    const header = cells.map((cell, column) => text(cell) || text(previous[column]));
    return { header, rows: rows.slice(index + 1) };
  }
  throw new SettlementRequestError(
    "unsupported_file",
    `The worksheet is missing the expected header row (${requiredHeaders.join(", ")}).`,
    400,
  );
}

export function text(cell: SheetCell | undefined): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "number") return Number.isInteger(cell) ? String(cell) : String(cell);
  if (typeof cell === "boolean") return cell ? "true" : "false";
  return cell.trim();
}

export function number(cell: SheetCell | undefined): number {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : 0;
  const parsed = Number(text(cell).replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function readColumn(table: SheetTable, row: SheetRow, name: string): SheetCell | undefined {
  const column = table.header.indexOf(name);
  return column === -1 ? undefined : row[column];
}

export function readColumnText(table: SheetTable, row: SheetRow, ...names: string[]): string {
  for (const name of names) {
    const value = text(readColumn(table, row, name));
    if (value) return value;
  }
  return "";
}

export function readColumnNumber(table: SheetTable, row: SheetRow, ...names: string[]): number {
  for (const name of names) {
    const column = table.header.indexOf(name);
    if (column !== -1) return number(row[column]);
  }
  return 0;
}
