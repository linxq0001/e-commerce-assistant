import json
import re
from pathlib import Path

html = Path("/tmp/order-receipts-page-20261025.html").read_text()
quoted_chunks = re.findall(
    r'self\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)</script>',
    html,
)
chunks = [json.loads(chunk) for chunk in quoted_chunks]
stream = "".join(chunks)
print(json.dumps({
    "quoted_chunks": len(quoted_chunks),
    "stream_chars": len(stream),
    "target_at": stream.find("9200190352018936566834"),
    "parameters_at": stream.find("parameters"),
    "rows_at": stream.find('"rows":'),
    "summary_at": stream.find('"summary":'),
    "orders_at": stream.find('"orders":'),
}, ensure_ascii=False))
start = stream.find('"rows":')
if start < 0:
    raise SystemExit("received rows not found")
rows, consumed = json.JSONDecoder().raw_decode(stream[start + len('"rows":'):])
print(json.dumps({
    "chunks": len(chunks),
    "rows": len(rows),
    "consumed": consumed,
}, ensure_ascii=False))
Path("/tmp/order-received-rows-20261025.json").write_text(
    json.dumps(rows, ensure_ascii=False),
)
