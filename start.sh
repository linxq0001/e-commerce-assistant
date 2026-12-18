#!/usr/bin/env bash
# 启动本机系统：PostgreSQL 容器 + Web、七个 API 和三个 worker。
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$repo_dir"

run_dir="$repo_dir/.run"
pid_file="$run_dir/dev.pid"
log_file="$run_dir/dev.log"
web_port="${WEB_PORT:-3000}"
service_ports=(4101 4102 4103 4104 4105 4106 4107)
wait_seconds="${START_WAIT_SECONDS:-90}"

info() { printf '%s\n' "$*"; }
fail() { printf '错误：%s\n' "$*" >&2; exit 1; }

port_in_use() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

postgres_ready() {
  local container_id
  container_id="$(docker compose ps -q postgres 2>/dev/null || true)"
  [[ -n "$container_id" ]] || return 1
  [[ "$(docker inspect --format \
    '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
    "$container_id" 2>/dev/null)" == "healthy" ]]
}

wait_for_postgres() {
  local deadline=$((SECONDS + wait_seconds))
  while ((SECONDS < deadline)); do
    postgres_ready && return 0
    sleep 1
  done
  return 1
}

app_running() {
  [[ -f "$pid_file" ]] || return 1
  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

wait_for_web() {
  local pid="$1"
  local deadline=$((SECONDS + wait_seconds))
  while ((SECONDS < deadline)); do
    if curl -fsS -o /dev/null "http://127.0.0.1:${web_port}/" 2>/dev/null; then
      return 0
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      return 2
    fi
    sleep 1
  done
  return 1
}

command -v node >/dev/null 2>&1 || fail "缺少 node，请先安装 Node.js 24 或更高版本。"
command -v npm >/dev/null 2>&1 || fail "缺少 npm，请先安装 Node.js 24 或更高版本。"
command -v docker >/dev/null 2>&1 || fail "缺少 docker，请先安装并启动 Docker Desktop。"
docker info >/dev/null 2>&1 || fail "Docker 未运行，请先启动 Docker Desktop。"

mkdir -p "$run_dir"

if app_running; then
  info "系统已在运行（PID $(cat "$pid_file")）。需要重启请执行：./stop.sh && ./start.sh"
  exit 0
fi

# 清掉上次异常退出留下的空 pid 文件
if [[ -f "$pid_file" ]]; then
  rm -f "$pid_file"
fi

busy_ports=()
for port in "$web_port" "${service_ports[@]}"; do
  if port_in_use "$port"; then
    busy_ports+=("$port")
  fi
done
if ((${#busy_ports[@]} > 0)); then
  fail "端口已被占用：${busy_ports[*]}"$'\n'"先执行 ./stop.sh；仍然占用时手动结束这些端口的进程。"
fi

info "启动 PostgreSQL 容器…"
docker compose up -d postgres >/dev/null
if ! wait_for_postgres; then
  fail "PostgreSQL 未在 ${wait_seconds}s 内就绪，查看日志：docker compose logs --tail=50 postgres"
fi

info "启动应用（日志：${log_file}）…"
: >"$log_file"
nohup node scripts/dev.mjs >>"$log_file" 2>&1 </dev/null &
dev_pid=$!
echo "$dev_pid" >"$pid_file"

set +e
wait_for_web "$dev_pid"
ready_status=$?
set -e

if ((ready_status != 0)); then
  printf '\n最近日志（%s）：\n' "$log_file" >&2
  tail -n 30 "$log_file" >&2 || true
  if ((ready_status == 2)); then
    rm -f "$pid_file"
    fail "应用进程已退出，系统未启动。"
  fi
  fail "系统未在 ${wait_seconds}s 内就绪，可执行 ./stop.sh 收尾后排查。"
fi

info ""
info "系统已启动："
info "  前端       http://127.0.0.1:${web_port}"
info "  采集       http://127.0.0.1:4101"
info "  发布       http://127.0.0.1:4102"
info "  选品       http://127.0.0.1:4103"
info "  店铺       http://127.0.0.1:4104"
info "  结算       http://127.0.0.1:4105"
info "  维护       http://127.0.0.1:4106"
info "  采购物流   http://127.0.0.1:4107"
info "  PostgreSQL 127.0.0.1:${POSTGRES_PORT:-5432}"
info "  日志       $log_file"
info "  停止       ./stop.sh"
