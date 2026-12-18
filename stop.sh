#!/usr/bin/env bash
# 停止本机系统。默认只停应用，PostgreSQL 容器继续运行；加 --postgres 一并停止数据库。
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$repo_dir"

run_dir="$repo_dir/.run"
pid_file="$run_dir/dev.pid"
web_port="${WEB_PORT:-3000}"
service_ports=(4101 4102 4103 4104 4105 4106 4107)
grace_seconds="${STOP_GRACE_SECONDS:-20}"

info() { printf '%s\n' "$*"; }
fail() { printf '错误：%s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
用法：./stop.sh [--postgres]

  （无参数）    停止 Web、七个 API 和三个 worker，保留 PostgreSQL 容器
  --postgres   连同 PostgreSQL 容器一起停止（postgres-data 数据保留）
USAGE
}

stop_postgres=0
for arg in "$@"; do
  case "$arg" in
    --postgres|--all) stop_postgres=1 ;;
    -h|--help) usage; exit 0 ;;
    *) fail "未知参数：${arg}（可用 --postgres）" ;;
  esac
done

wait_for_exit() {
  local pid="$1"
  local deadline=$((SECONDS + grace_seconds))
  while ((SECONDS < deadline)); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 1
  done
  return 1
}

stopped_app=0
if [[ -f "$pid_file" ]]; then
  dev_pid="$(cat "$pid_file" 2>/dev/null || true)"
  rm -f "$pid_file"
  if [[ -n "$dev_pid" ]] && kill -0 "$dev_pid" 2>/dev/null; then
    info "停止应用（PID ${dev_pid}）…"
    kill -TERM "$dev_pid" 2>/dev/null || true
    if ! wait_for_exit "$dev_pid"; then
      info "进程未在 ${grace_seconds}s 内退出，强制结束。"
      kill -KILL "$dev_pid" 2>/dev/null || true
      sleep 1
    fi
    stopped_app=1
  fi
fi

# 兜底：清理仍然占用本系统端口的残留进程（只处理属于本仓库的进程）
leftovers=()
for port in "$web_port" "${service_ports[@]}"; do
  while read -r pid; do
    [[ -n "$pid" ]] || continue
    command_line="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    case "$command_line" in
      *"$repo_dir"*)
        leftovers+=("$pid")
        info "结束残留进程（PID ${pid}，端口 ${port}）"
        kill -TERM "$pid" 2>/dev/null || true
        ;;
      *) info "端口 ${port} 被其他进程占用（PID ${pid}），未处理：${command_line}" ;;
    esac
  done < <(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)
done
if ((${#leftovers[@]} > 0)); then
  sleep 2
  for pid in "${leftovers[@]}"; do
    kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null || true
  done
fi

if ((!stopped_app && ${#leftovers[@]} == 0)); then
  info "应用未在运行。"
fi

if ((stop_postgres)); then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    info "停止 PostgreSQL 容器（postgres-data 数据保留）…"
    docker compose stop postgres >/dev/null
  else
    info "Docker 未运行，跳过 PostgreSQL。"
  fi
fi

still_listening=()
for port in "$web_port" "${service_ports[@]}"; do
  lsof -nP -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1 && still_listening+=("$port")
done
if ((${#still_listening[@]} > 0)); then
  fail "端口仍被占用：${still_listening[*]}"
fi

info "系统已停止。"
