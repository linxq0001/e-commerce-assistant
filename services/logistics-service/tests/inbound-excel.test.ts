import { strFromU8, unzipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { readFirstWorksheetRows } from "../../settlement-service/src/xlsx.js";
import { buildInboundWorkbookBytes } from "../src/inbound-excel.js";

describe("inbound excel workbook generator", () => {
  test("writes four-column text cells without losing 19-digit tracking precision", () => {
    const bytes = buildInboundWorkbookBytes([
      {
        orderNo: "GSU1AV51500MXXX",
        carrier: "xxx",
        tracking: "3316617194199056286",
        quantity: 1,
      },
      {
        orderNo: "GSU1AD41W001KC3",
        carrier: "圆通速递",
        tracking: "YT7657350523152",
        quantity: 2,
      },
    ]);

    const parsed = readFirstWorksheetRows(bytes);
    expect(parsed).toEqual([
      ["订单号", "承运商", "运单号", "备注"],
      ["GSU1AV51500MXXX", "xxx", "3316617194199056286", "1"],
      ["GSU1AD41W001KC3", "圆通速递", "YT7657350523152", "2"],
    ]);

    const files = unzipSync(bytes);
    const sheetXml = strFromU8(files["xl/worksheets/sheet1.xml"]!);
    expect(sheetXml).toContain('t="inlineStr"');
    expect(sheetXml).toContain(">3316617194199056286</t>");
  });
});
