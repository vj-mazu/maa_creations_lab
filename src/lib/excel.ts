import ExcelJS from "exceljs";
import type { Dataset, Loaded } from "./datasets";

function colLetter(n: number) {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * One worksheet per dataset: frozen bold header, filters, real dates and
 * numbers (not text), and a Total row using SUM formulas so it stays live
 * when the user filters or edits inside Excel.
 */
export async function buildWorkbook(parts: { dataset: Dataset; loaded: Loaded }[], subtitle: string) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Sree Maa Digi Press";
  wb.created = new Date();

  for (const { dataset, loaded } of parts) {
    const ws = wb.addWorksheet(dataset.label.replace(/[\\/*?:[\]]/g, " ").slice(0, 31), {
      views: [{ state: "frozen", ySplit: 1, xSplit: 0 }],
    });
    ws.columns = dataset.columns.map((c) => ({ header: c.label, key: c.key, width: c.width }));

    const header = ws.getRow(1);
    header.height = 22;
    header.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    });

    for (const r of loaded.rows) {
      const values: Record<string, ExcelJS.CellValue> = {};
      for (const c of dataset.columns) {
        const v = r[c.key] ?? null;
        values[c.key] = c.type === "date" && typeof v === "string" ? new Date(`${v}T00:00:00Z`) : v;
      }
      ws.addRow(values);
    }

    dataset.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      if (c.type === "money") col.numFmt = "#,##0.00";
      else if (c.type === "int") col.numFmt = "#,##0";
      else if (c.type === "date") col.numFmt = "dd-mmm-yyyy";
      if (c.type === "money" || c.type === "int") col.alignment = { horizontal: "right" };
      else if (c.type === "date") col.alignment = { horizontal: "center" };
    });

    const n = loaded.rows.length;
    if (n > 0) {
      const sumCols = dataset.columns.map((c, i) => ({ c, i })).filter(({ c }) => c.sum);
      if (sumCols.length) {
        const totalRow = ws.addRow({});
        const first = dataset.columns.findIndex((c) => !c.sum);
        totalRow.getCell(first >= 0 ? first + 1 : 1).value = "TOTAL";
        for (const { c, i } of sumCols) {
          const L = colLetter(i + 1);
          totalRow.getCell(i + 1).value = { formula: `SUM(${L}2:${L}${n + 1})`, result: loaded.sums[c.key] ?? 0 };
          totalRow.getCell(i + 1).numFmt = c.type === "money" ? "#,##0.00" : "#,##0";
        }
        totalRow.eachCell({ includeEmpty: true }, (cell) => {
          cell.font = { bold: true };
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0E7FF" } };
        });
      }
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: n + 1, column: dataset.columns.length } };
    }

    // full grid: a thin border on every cell, like a normal Excel table
    const edge = { style: "thin" as const, color: { argb: "FF64748B" } };
    const lastRow = ws.rowCount;
    for (let r = 1; r <= lastRow; r++) {
      const isTotal = r === lastRow && n > 0 && dataset.columns.some((c) => c.sum);
      for (let c = 1; c <= dataset.columns.length; c++) {
        const cell = ws.getCell(r, c);
        cell.border = { top: isTotal ? { style: "medium", color: { argb: "FF4F46E5" } } : edge, left: edge, bottom: edge, right: edge };
        if (r > 1 && !isTotal) cell.alignment = { ...cell.alignment, vertical: "middle", wrapText: false };
      }
    }
    ws.headerFooter.oddFooter = `&L${subtitle}&RPage &P of &N`;
    ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  }

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}
