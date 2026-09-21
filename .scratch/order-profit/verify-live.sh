#!/bin/zsh
# 端到端验证：起真实的选品服务与结算服务，导入真实文件，读取收益报表。
set -euo pipefail

ROOT="/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant"
ORDER_FILE="/Users/xiaoqiang/Library/Application Support/ziniaobrowserdatas/ziniao browser/女鞋-001/导出订单-供货价-2026-09-19+05_48--931731379.xlsx"
LEDGER_DIR="/Users/xiaoqiang/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/wxid_5809968099612_5bc2/msg/file/2026-09"
TOKEN="verify-token"

cd "$ROOT"
set -a
source ./.env
set +a

export SELECTION_SERVICE_PORT=4193
export SELECTION_SERVICE_TOKEN="$TOKEN"
export COLLECTION_SERVICE_TOKEN="$TOKEN"
export SETTLEMENT_SERVICE_PORT=4195
export SETTLEMENT_SERVICE_TOKEN="$TOKEN"
export SELECTION_SERVICE_URL="http://127.0.0.1:4193"
# 选品服务读取已入选商品时会回查采集批次，因此也要起一个使用同一 token 的采集服务。
export COLLECTION_SERVICE_PORT=4191
export COLLECTION_SERVICE_URL="http://127.0.0.1:4191"

npx tsx services/collection-service/src/main.ts >/tmp/verify-collection.log 2>&1 &
COLLECTION_PID=$!
npx tsx services/selection-service/src/main.ts >/tmp/verify-selection.log 2>&1 &
SELECTION_PID=$!
npx tsx services/settlement-service/src/main.ts >/tmp/verify-settlement.log 2>&1 &
SETTLEMENT_PID=$!

cleanup() {
  kill "$COLLECTION_PID" "$SELECTION_PID" "$SETTLEMENT_PID" 2>/dev/null || true
}
trap cleanup EXIT

for _ in $(seq 1 40); do
  if curl -fsS -H "authorization: Bearer $TOKEN" http://127.0.0.1:4195/v1/health >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -fsS -H "authorization: Bearer $TOKEN" http://127.0.0.1:4195/v1/health | head -c 200
echo

upload() {
  local kind="$1" file="$2"
  curl -fsS -X POST \
    -H "authorization: Bearer $TOKEN" \
    -H "content-type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" \
    -H "x-file-name: $(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$(basename "$file")")" \
    --data-binary "@$file" \
    "http://127.0.0.1:4195/v1/imports/$kind" | head -c 220
  echo
}

upload official-orders "$ORDER_FILE"
for file in "$LEDGER_DIR"/*林小姐*.xlsx; do
  upload forwarder-ledger "$file"
done

echo "--- 重复导入同一份官方订单 ---"
upload official-orders "$ORDER_FILE"

echo "--- 收益报表 ---"
curl -fsS -H "authorization: Bearer $TOKEN" http://127.0.0.1:4195/v1/order-profits \
  | node -e "
    let text='';
    process.stdin.on('data', (chunk) => { text += chunk; });
    process.stdin.on('end', () => {
      const report = JSON.parse(text);
      console.log('summary', JSON.stringify(report.summary));
      console.log('按收货日', report.byReceivedDay.map((d) => \`\${d.receivedLabel}:包裹\${d.packageCount}/支出\${d.forwarderCostCny}/收益\${d.profitCny}\`).join(' | '));
      const received = report.orders.filter((row) => row.received);
      console.log('官方订单', report.orders.length, '行，已签收', received.length, '行');
      console.log('前两行', JSON.stringify(received.slice(0, 2).map((r) => ({订单:r.orderNumber, 货号:r.productCode, 采购价:r.supplierPriceCny, 支出:r.forwarderCostCny, 收益:r.profitCny}))));
      console.log('尾程费用', JSON.stringify(received.slice(0, 2).map((r) => ({
        订单: r.orderNumber, 尾程面单: r.lastMileCny, 尾程运费: r.lastMileFreightCny, 货代支出: r.forwarderCostCny, 重量: r.weightKg,
        来源: r.lastMileFreightSource,
      }))));
      console.log('未签收', JSON.stringify(report.orders.filter((row) => !row.received).map((r) => r.orderNumber + ':' + r.pendingReason)));
      console.log('未签收', report.summary.unreceivedOrderCount, '无效', report.invalid.length, '缺价行', report.summary.missingPriceLineCount);
    });
  "

echo "--- 统一前端 /orders 页面 ---"
# 直接检查已经在跑的开发服务器，避免和它抢 .next 目录。
curl -fsS http://127.0.0.1:3000/orders/official-orders >/tmp/verify-orders.html
node -e "
  const html = require('node:fs').readFileSync('/tmp/verify-orders.html', 'utf8').replace(/<!-- -->/g, '');
  const probe = ['官方订单', '货代已签收 20 单', '已签收 9月', '已出单未收', '未下单', 'GSU1S703500N8YK', '¥94.40'];
  for (const item of probe) console.log(item, html.includes(item) ? 'OK' : '缺失');
  console.log('页面字节数', html.length);
"
