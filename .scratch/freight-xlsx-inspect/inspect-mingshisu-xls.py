import json
import sys

import xlrd


book = xlrd.open_workbook(sys.argv[1], formatting_info=True)
sheets = []
for index in range(book.nsheets):
    sheet = book.sheet_by_index(index)
    visibility = book.sheet_visibility[index] if index < len(book.sheet_visibility) else 0
    hidden_columns = [
        column
        for column, info in sheet.colinfo_map.items()
        if getattr(info, "hidden", 0)
    ]
    visible_columns = [column for column in range(sheet.ncols) if column not in hidden_columns]
    rows = []
    for row_index in range(sheet.nrows):
        values = []
        for column in visible_columns:
            cell = sheet.cell(row_index, column)
            value = cell.value
            if cell.ctype == xlrd.XL_CELL_DATE:
                value = xlrd.xldate_as_datetime(value, book.datemode).isoformat(sep=" ")
            values.append(value)
        rows.append(values)
    sheets.append({
        "index": index,
        "name": sheet.name,
        "visibility": visibility,
        "rows": sheet.nrows,
        "columns": sheet.ncols,
        "hiddenColumnsZeroBased": hidden_columns,
        "visibleColumnsZeroBased": visible_columns,
        "visibleValues": rows,
    })

print(json.dumps({"sheets": sheets}, ensure_ascii=False, indent=2))
