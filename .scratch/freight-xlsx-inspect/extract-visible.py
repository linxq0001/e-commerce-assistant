import json
import sys
from datetime import date, datetime, time

from openpyxl import load_workbook
from openpyxl.utils.datetime import to_excel
from openpyxl.utils import get_column_letter


def normalize(value):
    if isinstance(value, (datetime, date)):
        return {"type": "excelDate", "value": to_excel(value)}
    if isinstance(value, time):
        return {"type": "time", "value": value.isoformat()}
    return value


workbook = load_workbook(sys.argv[1], data_only=True, read_only=False)
worksheet = workbook.active
visible_columns = [
    index
    for index in range(1, worksheet.max_column + 1)
    if not worksheet.column_dimensions[get_column_letter(index)].hidden
]

headers = [worksheet.cell(2, index).value for index in visible_columns]
rows = []
for row_index in range(3, worksheet.max_row + 1):
    row = [normalize(worksheet.cell(row_index, index).value) for index in visible_columns]
    rows.append(row)

print(json.dumps({"headers": headers, "rows": rows}, ensure_ascii=False))
