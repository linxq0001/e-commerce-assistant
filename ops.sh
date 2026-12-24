#!/usr/bin/env bash
# 系统统一维护命令：覆盖本地服务、PostgreSQL 18 数据库、云端 VPS 与本机 PM2 Worker。
# 兼容 macOS 默认 Bash 3.2 与 Linux Bash 5+。
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$repo_dir"

run_dir="$repo_dir/.run"
dev_pid_file="$run_dir/dev.pid"
dev_log_file="$run_dir/dev.log"
worker_ecosystem="$repo_dir/ecosystem.local-worker.cjs"

info() { printf '%s\n' "$*"; }
warn() { printf '警告：%s\n' "$*" >&2; }
fail() { printf '错误：%s\n' "$*" >&2; exit 1; }

# 从 .env 安全读取单个配置键（不执行 source，避免副作用）
read_dotenv_value() {
  local key="$1"
  local env_file="$repo_dir/.env"
  [[ -f "$env_file" ]] || return 0
  local line=""
  local raw=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    case "$line" in
      ''|'#'*) continue ;;
    esac
    if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      if [[ "${BASH_REMATCH[2]}" == "$key" ]]; then
        raw="${BASH_REMATCH[3]}"
      fi
    fi
  done < "$env_file"
  [[ -n "$raw" ]] || return 0
  if [[ "$raw" =~ ^\"(.*)\"[[:space:]]*$ ]]; then
    raw="${BASH_REMATCH[1]}"
  elif [[ "$raw" =~ ^\'(.*)\'[[:space:]]*$ ]]; then
    raw="${BASH_REMATCH[1]}"
  else
    raw="${raw%%#*}"
    raw="${raw%"${raw##*[![:space:]]}"}"
  fi
  printf '%s' "$raw"
}

resolve_cfg() {
  local var_name="$1"
  local default_val="$2"
  local current="${!var_name-}"
  if [[ -n "$current" ]]; then
    printf '%s' "$current"
    return 0
  fi
  local from_env
  from_env="$(read_dotenv_value "$var_name")"
  if [[ -n "$from_env" ]]; then
    printf '%s' "$from_env"
    return 0
  fi
  printf '%s' "$default_val"
}

web_port="$(resolve_cfg WEB_PORT 3000)"
postgres_port="$(resolve_cfg POSTGRES_PORT 5432)"
postgres_user="$(resolve_cfg POSTGRES_USER commerce)"
cloud_ssh_host="$(resolve_cfg CLOUD_SSH_HOST "")"
cloud_repo_dir="$(resolve_cfg CLOUD_REPO_DIR /opt/e-commerce-assistant)"

# 端口与服务定义（格式：port:health_path:name）
SERVICE_SPECS=(
  "${web_port}:/:Web 前端"
  "4101:/health:采集服务"
  "4102:/health:发布服务"
  "4103:/health:选品服务"
  "4104:/health:店铺服务"
  "4105:/health:结算服务"
  "4106:/health:平台维护"
  "4107:/health:采购物流"
)

usage() {
  cat <<'USAGE'
系统维护命令（./ops.sh）

用法：
  ./ops.sh <命令> [参数]

本地服务运维：
  start                         启动 PostgreSQL 与整套本地系统（调用 ./start.sh）
  stop [--postgres|--all]       停止本地应用；加 --postgres 连同 PG 容器一起停
  restart [--postgres|--all]    重启本地系统（stop 后再 start）
  update [选项]                 一键更新最新代码、迁移数据库、构建并重启服务（详见 ./ops.sh update --help）
  status                        查看本地进程、8 个端口健康状态、PG 与 PM2 Worker 状态
  health                        对 Web 与 7 个微服务做 HTTP 探活（全部通过返回 0）
  logs [-f] [-n 行数] [关键词]  查看 .run/dev.log（默认最后 100 行）

数据库维护（PostgreSQL 18）：
  db up                         启动 PostgreSQL 容器并等待健康检查通过
  db stop                       停止 PostgreSQL 容器（保留 postgres-data 数据卷）
  db status                     查看容器状态、端口监听及 pg_isready 结果
  db logs [-f] [-n 行数]        查看 PostgreSQL 容器日志
  db migrate [服务|all]         执行数据库迁移（默认 all；可选 collection/selection/publishing/store/settlement/maintenance/logistics）
  db backup [--with-data] [目录] 导出全库 SQL 到 .run/backups/（加 --with-data 同时打包 data/）
  db restore <SQL文件> [--yes]  从 SQL 备份文件恢复（默认需交互确认）
  db psql [数据库名]            进入 psql 交互终端（默认 postgres）

云端 VPS 与本机 PM2 Worker 运维：
  cloud status                  查看 docker-compose.cloud.yml 容器状态
  cloud deploy [--no-build] [服务...]  构建并滚动更新云端服务
  cloud update [--no-build] [--skip-pull] [服务...]  拉取最新代码并重建云端服务
  cloud restart [服务...]       重启云端全部或指定服务
  cloud logs [-f] [-n 行数] [服务]     查看云端容器日志
  cloud reload-caddy            热重载云端 Caddyfile 配置
  worker status                 查看本机 PM2 Worker 状态（ecosystem.local-worker.cjs）
  worker start [--build]        启动本机 PM2 Worker（加 --build 先执行 npm run build）
  worker stop                   停止本机 PM2 Worker
  worker restart [进程名]       重启全部或指定 PM2 Worker
  worker delete                 从 PM2 移除本机 Worker 进程组
  worker logs [-n 行数] [进程名] 查看 PM2 Worker 日志

校验工具：
  check                         运行全仓类型检查与测试（npm run typecheck && npm test）

常用环境变量（也可写入 .env）：
  WEB_PORT                      Web 端口（默认 3000）
  POSTGRES_PORT / POSTGRES_USER 本地 PG 端口/用户（默认 5432 / commerce）
  CLOUD_SSH_HOST                配置后 cloud 子命令自动通过 SSH 在远端 VPS 执行
  CLOUD_REPO_DIR                远端 VPS 仓库目录（默认 /opt/e-commerce-assistant）
  ENV_FILE                      传给 ecosystem.local-worker.cjs 的环境变量文件路径
USAGE
}

db_usage() {
  cat <<'USAGE'
用法：./ops.sh db <子命令> [参数]

子命令：
  up                            启动 PostgreSQL 容器并等待健康就绪
  stop                          停止 PostgreSQL 容器（保留数据卷）
  status                        查看容器状态、端口和 pg_isready 探活
  logs [-f] [-n 行数]           查看 PostgreSQL 容器日志（默认最后 100 行）
  migrate [服务|all]            执行迁移（all | collection | selection | publishing | store | settlement | maintenance | logistics）
  backup [--with-data] [目录]   备份全部逻辑库 SQL（默认写入 .run/backups/）
  restore <SQL文件> [--yes]     将 SQL 文件恢复到 PostgreSQL
  psql [数据库名]               打开 psql 客户端（默认 postgres）
USAGE
}

cloud_usage() {
  cat <<'USAGE'
用法：./ops.sh cloud <子命令> [参数]

说明：设置 CLOUD_SSH_HOST 后自动通过 SSH 在远端 VPS 的 CLOUD_REPO_DIR 执行；未设置则在当前目录执行。

子命令：
  status                        查看云端服务状态（docker compose -f docker-compose.cloud.yml ps）
  deploy [--no-build] [服务...] 构建并启动/更新云端服务
  update [--no-build] [--skip-pull] [服务...]  远端/云端 git pull --ff-only 后重建更新服务
  restart [服务...]             重启云端全部或指定服务
  logs [-f] [-n 行数] [服务]    查看云端服务日志（默认最后 100 行）
  reload-caddy                  热重载 Caddy 配置（/etc/caddy/Caddyfile）
USAGE
}

update_usage() {
  cat <<'USAGE'
用法：./ops.sh update [选项]

说明：默认更新当前本机环境（校验工作区无未提交修改 -> git pull --ff-only -> package-lock 变更时 npm install -> 迁移数据库 -> 重启本地服务）。

选项：
  --cloud [服务...]             改为更新云端 VPS（等价于 ./ops.sh cloud update）
  --worker                      迁移后执行 npm run build 并通过 PM2 重启/拉起本机 Worker
  --skip-pull                   跳过 git pull（用于仅应用本地已修改代码并重启/迁移）
  --install                     强制执行 npm install（即使 package-lock.json 未变化）
  --skip-migrate                跳过 npm run migrate:all
  --no-restart                  只更新代码、依赖和迁移，不重启服务
  --no-build                    仅配合 --cloud 使用：云端更新时不重新 build 镜像
  -h, --help                    显示本帮助
USAGE
}

worker_usage() {
  cat <<'USAGE'
用法：./ops.sh worker <子命令> [参数]

说明：通过 PM2 管理本机执行面进程（ecosystem.local-worker.cjs），可用 ENV_FILE 指定环境文件。

子命令：
  status                        查看本机 PM2 进程状态
  start [--build]               启动 PM2 Worker（加 --build 先执行 npm run build）
  stop                          停止 PM2 Worker
  restart [进程名]              重启全部或指定 PM2 进程
  delete                        从 PM2 移除 ecosystem.local-worker.cjs 进程组
  logs [-n 行数] [进程名]       查看 PM2 日志（默认最后 100 行）
USAGE
}

docker_available() {
  command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1
}

require_docker() {
  command -v docker >/dev/null 2>&1 || fail "未找到 docker 命令，请先安装 Docker。"
  docker info >/dev/null 2>&1 || fail "Docker 守护进程未运行，请先启动 Docker Desktop / Docker 服务。"
}

postgres_container_id() {
  docker compose ps -q postgres 2>/dev/null || true
}

postgres_health_state() {
  local cid="$1"
  [[ -n "$cid" ]] || return 1
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true
}

listening_pid_on_port() {
  local port="$1"
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true
  fi
}

http_probe() {
  local port="$1"
  local path="$2"
  command -v curl >/dev/null 2>&1 || return 2
  curl -fsS --max-time 2 -o /dev/null "http://127.0.0.1:${port}${path}" 2>/dev/null
}

read_pid_if_alive() {
  local file="$1"
  [[ -f "$file" ]] || return 1
  local pid
  pid="$(cat "$file" 2>/dev/null || true)"
  [[ -n "$pid" ]] || return 1
  if kill -0 "$pid" 2>/dev/null; then
    printf '%s' "$pid"
    return 0
  fi
  return 1
}

cmd_status() {
  info "=== 本地应用状态 ==="
  local master_pid=""
  if master_pid="$(read_pid_if_alive "$dev_pid_file")"; then
    info "主进程：运行中（PID ${master_pid}，日志 ${dev_log_file}）"
  else
    info "主进程：未运行（或由前台 npm run dev 启动）"
  fi

  info ""
  info "端口与健康检查："
  local spec port path label pid http_state
  for spec in "${SERVICE_SPECS[@]}"; do
    port="${spec%%:*}"
    local rest="${spec#*:}"
    path="${rest%%:*}"
    label="${rest#*:}"
    pid="$(listening_pid_on_port "$port")"
    if [[ -n "$pid" ]]; then
      if http_probe "$port" "$path"; then
        http_state="健康"
      else
        http_state="无响应(${path})"
      fi
      printf '  %-10s 127.0.0.1:%-5s  监听中 (PID %-7s)  %s\n' "$label" "$port" "$pid" "$http_state"
    else
      printf '  %-10s 127.0.0.1:%-5s  未监听\n' "$label" "$port"
    fi
  done

  info ""
  info "=== PostgreSQL 18 状态 ==="
  if docker_available; then
    local cid="" state=""
    cid="$(postgres_container_id)"
    if [[ -n "$cid" ]]; then
      state="$(postgres_health_state "$cid")"
      info "容器：${cid:0:12}（状态：${state:-unknown}，端口：127.0.0.1:${postgres_port}）"
    else
      info "容器：未创建或已移除（docker compose up -d postgres 可启动）"
    fi
  else
    info "Docker：未运行，无法检查 PostgreSQL 容器"
  fi

  info ""
  info "=== 本机 PM2 Worker 状态 ==="
  if command -v pm2 >/dev/null 2>&1; then
    local pm2_out=""
    pm2_out="$(pm2 list --no-color 2>/dev/null | grep -E 'eca-|─|name' || true)"
    if [[ -n "$pm2_out" ]] && printf '%s\n' "$pm2_out" | grep -q 'eca-'; then
      printf '%s\n' "$pm2_out"
    else
      info "PM2：暂无 eca-* Worker 运行"
    fi
  else
    info "PM2：未安装（仅云端拆分模式需要）"
  fi
}

cmd_health() {
  local all_ok=0
  local spec port path label
  for spec in "${SERVICE_SPECS[@]}"; do
    port="${spec%%:*}"
    local rest="${spec#*:}"
    path="${rest%%:*}"
    label="${rest#*:}"
    if http_probe "$port" "$path"; then
      printf '[OK]   %-10s http://127.0.0.1:%s%s\n' "$label" "$port" "$path"
    else
      printf '[FAIL] %-10s http://127.0.0.1:%s%s\n' "$label" "$port" "$path"
      all_ok=1
    fi
  done
  return "$all_ok"
}

view_log_file() {
  local file="$1"
  shift
  local follow=0
  local lines=100
  local keyword=""

  while (($# > 0)); do
    case "$1" in
      -f|--follow) follow=1; shift ;;
      -n)
        (($# >= 2)) || fail "-n 需要指定行数"
        lines="$2"; shift 2 ;;
      -n*)
        lines="${1#-n}"; shift ;;
      -h|--help)
        fail "用法：logs [-f] [-n 行数] [关键词]" ;;
      -*)
        fail "未知参数：$1" ;;
      *)
        keyword="$1"; shift ;;
    esac
  done

  [[ "$lines" =~ ^[0-9]+$ ]] || fail "行数必须是正整数：${lines}"
  [[ -f "$file" ]] || fail "日志文件不存在：${file}"

  if ((follow)); then
    if [[ -n "$keyword" ]]; then
      tail -n "$lines" -f "$file" | grep --line-buffered -F -- "$keyword"
    else
      tail -n "$lines" -f "$file"
    fi
  else
    if [[ -n "$keyword" ]]; then
      grep -F -- "$keyword" "$file" | tail -n "$lines" || true
    else
      tail -n "$lines" "$file"
    fi
  fi
}

cmd_db() {
  (($# >= 1)) || { db_usage; return 0; }
  local sub="$1"
  shift
  case "$sub" in
    -h|--help|help)
      db_usage
      ;;
    up)
      require_docker
      info "启动 PostgreSQL 容器…"
      docker compose up -d postgres
      local deadline=$((SECONDS + 60))
      while ((SECONDS < deadline)); do
        local cid="" state=""
        cid="$(postgres_container_id)"
        state="$(postgres_health_state "$cid")"
        if [[ "$state" == "healthy" ]]; then
          info "PostgreSQL 已就绪（127.0.0.1:${postgres_port}）。"
          return 0
        fi
        sleep 1
      done
      fail "PostgreSQL 未在 60s 内就绪，请检查：./ops.sh db logs"
      ;;
    stop)
      require_docker
      info "停止 PostgreSQL 容器（postgres-data 数据卷保留）…"
      docker compose stop postgres
      ;;
    status)
      if ! docker_available; then
        info "Docker 未运行，无法读取 PostgreSQL 容器状态。"
        return 0
      fi
      docker compose ps postgres
      local cid=""
      cid="$(postgres_container_id)"
      if [[ -n "$cid" ]]; then
        local state=""
        state="$(postgres_health_state "$cid")"
        info "健康状态：${state:-unknown} | 端口：127.0.0.1:${postgres_port}"
        if [[ "$state" == "healthy" || "$state" == "running" ]]; then
          docker compose exec -T postgres pg_isready -U "$postgres_user" -d postgres || true
        fi
      else
        info "PostgreSQL 容器尚未创建。"
      fi
      ;;
    logs)
      require_docker
      local follow=0 lines=100
      while (($# > 0)); do
        case "$1" in
          -f|--follow) follow=1; shift ;;
          -n)
            (($# >= 2)) || fail "-n 需要指定行数"
            lines="$2"; shift 2 ;;
          -n*) lines="${1#-n}"; shift ;;
          *) fail "未知参数：$1" ;;
        esac
      done
      [[ "$lines" =~ ^[0-9]+$ ]] || fail "行数必须是正整数：${lines}"
      if ((follow)); then
        docker compose logs --tail="$lines" -f postgres
      else
        docker compose logs --tail="$lines" postgres
      fi
      ;;
    migrate)
      local target="${1:-all}"
      case "$target" in
        all)
          npm run migrate:all
          ;;
        collection|selection|publishing|store|settlement|maintenance|logistics)
          npm run "migrate:${target}"
          ;;
        *)
          fail "不支持的迁移目标：${target}（可选：all, collection, selection, publishing, store, settlement, maintenance, logistics）"
          ;;
      esac
      ;;
    backup)
      require_docker
      local with_data=0
      local out_dir="$run_dir/backups"
      while (($# > 0)); do
        case "$1" in
          --with-data) with_data=1; shift ;;
          -*) fail "未知参数：$1" ;;
          *) out_dir="$1"; shift ;;
        esac
      done
      local cid=""
      cid="$(postgres_container_id)"
      [[ -n "$cid" ]] || fail "PostgreSQL 容器未启动，请先执行 ./ops.sh db up"
      mkdir -p "$out_dir"
      local ts
      ts="$(date +%Y%m%d-%H%M%S)"
      local sql_file="${out_dir%/}/postgres-${ts}.sql"
      local tmp_file="${sql_file}.tmp"
      info "导出全库 SQL 到 ${sql_file}…"
      if ! docker compose exec -T postgres pg_dumpall -U "$postgres_user" > "$tmp_file"; then
        rm -f "$tmp_file"
        fail "pg_dumpall 失败。"
      fi
      [[ -s "$tmp_file" ]] || { rm -f "$tmp_file"; fail "导出的 SQL 文件为空，已取消。"; }
      mv "$tmp_file" "$sql_file"
      info "SQL 备份完成：${sql_file}（$(wc -c < "$sql_file" | tr -d ' ') 字节）"

      if ((with_data)); then
        [[ -d "$repo_dir/data" ]] || fail "未找到 data/ 目录，无法打包。"
        local data_archive="${out_dir%/}/data-${ts}.tar.gz"
        info "打包 data/ 到 ${data_archive}…"
        tar -czf "$data_archive" -C "$repo_dir" data
        info "数据目录备份完成：${data_archive}（$(wc -c < "$data_archive" | tr -d ' ') 字节）"
      fi
      ;;
    restore)
      require_docker
      local sql_file="" assume_yes=0
      while (($# > 0)); do
        case "$1" in
          --yes|-y) assume_yes=1; shift ;;
          -*) fail "未知参数：$1" ;;
          *)
            [[ -z "$sql_file" ]] || fail "只能指定一个 SQL 文件：$1"
            sql_file="$1"; shift ;;
        esac
      done
      [[ -n "$sql_file" ]] || fail "请指定要恢复的 SQL 文件：./ops.sh db restore <SQL文件> [--yes]"
      [[ -f "$sql_file" && -r "$sql_file" ]] || fail "SQL 文件不存在或不可读：${sql_file}"
      local cid=""
      cid="$(postgres_container_id)"
      [[ -n "$cid" ]] || fail "PostgreSQL 容器未启动，请先执行 ./ops.sh db up"

      if ((!assume_yes)); then
        printf '确认将 %s 恢复到 PostgreSQL（会写入/覆盖现有对象）？[y/N] ' "$sql_file"
        local answer=""
        IFS= read -r answer || true
        case "$answer" in
          y|Y|yes|YES) ;;
          *) info "已取消恢复。"; return 0 ;;
        esac
      fi

      info "正在恢复 ${sql_file}…"
      docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "$postgres_user" -d postgres < "$sql_file"
      info "恢复完成。"
      ;;
    psql)
      require_docker
      local db_name="${1:-postgres}"
      docker compose exec postgres psql -U "$postgres_user" -d "$db_name"
      ;;
    *)
      fail "未知 db 子命令：${sub}（查看帮助：./ops.sh db --help）"
      ;;
  esac
}

run_cloud_cmd() {
  if [[ -n "$cloud_ssh_host" ]]; then
    local remote_cmd="" arg=""
    for arg in "$@"; do
      remote_cmd+="$(printf '%q ' "$arg")"
    done
    local remote_cd
    remote_cd="$(printf '%q' "$cloud_repo_dir")"
    ssh "$cloud_ssh_host" "cd ${remote_cd} && ${remote_cmd}"
  else
    "$@"
  fi
}

cmd_cloud() {
  (($# >= 1)) || { cloud_usage; return 0; }
  local sub="$1"
  shift
  case "$sub" in
    -h|--help|help)
      cloud_usage
      ;;
    status)
      run_cloud_cmd docker compose -f docker-compose.cloud.yml ps
      ;;
    deploy)
      local build_flag="--build"
      local services=()
      while (($# > 0)); do
        case "$1" in
          --no-build) build_flag=""; shift ;;
          -*) fail "未知参数：$1" ;;
          *) services+=("$1"); shift ;;
        esac
      done
      if [[ -n "$build_flag" ]]; then
        run_cloud_cmd docker compose -f docker-compose.cloud.yml up -d --build ${services[@]+"${services[@]}"}
      else
        run_cloud_cmd docker compose -f docker-compose.cloud.yml up -d ${services[@]+"${services[@]}"}
      fi
      ;;
    update)
      local build_flag="--build" skip_pull=0
      local services=()
      while (($# > 0)); do
        case "$1" in
          --no-build) build_flag=""; shift ;;
          --skip-pull) skip_pull=1; shift ;;
          -*) fail "未知参数：$1" ;;
          *) services+=("$1"); shift ;;
        esac
      done
      if ((!skip_pull)); then
        info "拉取云端最新代码（git pull --ff-only）…"
        run_cloud_cmd git pull --ff-only
      fi
      info "更新并启动云端服务…"
      if [[ -n "$build_flag" ]]; then
        run_cloud_cmd docker compose -f docker-compose.cloud.yml up -d --build ${services[@]+"${services[@]}"}
      else
        run_cloud_cmd docker compose -f docker-compose.cloud.yml up -d ${services[@]+"${services[@]}"}
      fi
      ;;
    restart)
      run_cloud_cmd docker compose -f docker-compose.cloud.yml restart "$@"
      ;;
    logs)
      local follow=0 lines=100 svc=""
      while (($# > 0)); do
        case "$1" in
          -f|--follow) follow=1; shift ;;
          -n)
            (($# >= 2)) || fail "-n 需要指定行数"
            lines="$2"; shift 2 ;;
          -n*) lines="${1#-n}"; shift ;;
          -*) fail "未知参数：$1" ;;
          *) svc="$1"; shift ;;
        esac
      done
      [[ "$lines" =~ ^[0-9]+$ ]] || fail "行数必须是正整数：${lines}"
      if ((follow)); then
        if [[ -n "$svc" ]]; then
          run_cloud_cmd docker compose -f docker-compose.cloud.yml logs --tail="$lines" -f "$svc"
        else
          run_cloud_cmd docker compose -f docker-compose.cloud.yml logs --tail="$lines" -f
        fi
      else
        if [[ -n "$svc" ]]; then
          run_cloud_cmd docker compose -f docker-compose.cloud.yml logs --tail="$lines" "$svc"
        else
          run_cloud_cmd docker compose -f docker-compose.cloud.yml logs --tail="$lines"
        fi
      fi
      ;;
    reload-caddy)
      run_cloud_cmd docker compose -f docker-compose.cloud.yml exec -T caddy caddy reload --config /etc/caddy/Caddyfile
      ;;
    *)
      fail "未知 cloud 子命令：${sub}（查看帮助：./ops.sh cloud --help）"
      ;;
  esac
}

require_pm2() {
  command -v pm2 >/dev/null 2>&1 || fail "未找到 pm2，请先安装：npm i -g pm2"
}

cmd_worker() {
  (($# >= 1)) || { worker_usage; return 0; }
  local sub="$1"
  shift
  case "$sub" in
    -h|--help|help)
      worker_usage
      ;;
    status)
      if ! command -v pm2 >/dev/null 2>&1; then
        info "PM2：未安装（npm i -g pm2）"
        return 0
      fi
      pm2 status
      ;;
    start)
      require_pm2
      [[ -f "$worker_ecosystem" ]] || fail "未找到配置文件：${worker_ecosystem}"
      local do_build=0
      while (($# > 0)); do
        case "$1" in
          --build) do_build=1; shift ;;
          *) fail "未知参数：$1" ;;
        esac
      done
      if ((do_build)); then
        info "正在构建服务产物（npm run build）…"
        npm run build
      fi
      pm2 start "$worker_ecosystem"
      ;;
    stop)
      require_pm2
      [[ -f "$worker_ecosystem" ]] || fail "未找到配置文件：${worker_ecosystem}"
      pm2 stop "$worker_ecosystem"
      ;;
    restart)
      require_pm2
      if (($# >= 1)); then
        pm2 restart "$1"
      else
        [[ -f "$worker_ecosystem" ]] || fail "未找到配置文件：${worker_ecosystem}"
        pm2 restart "$worker_ecosystem"
      fi
      ;;
    delete)
      require_pm2
      [[ -f "$worker_ecosystem" ]] || fail "未找到配置文件：${worker_ecosystem}"
      pm2 delete "$worker_ecosystem"
      ;;
    logs)
      require_pm2
      local lines=100 name=""
      while (($# > 0)); do
        case "$1" in
          -n)
            (($# >= 2)) || fail "-n 需要指定行数"
            lines="$2"; shift 2 ;;
          -n*) lines="${1#-n}"; shift ;;
          -*) fail "未知参数：$1" ;;
          *) name="$1"; shift ;;
        esac
      done
      [[ "$lines" =~ ^[0-9]+$ ]] || fail "行数必须是正整数：${lines}"
      if [[ -n "$name" ]]; then
        pm2 logs "$name" --lines "$lines"
      else
        pm2 logs --lines "$lines"
      fi
      ;;
    *)
      fail "未知 worker 子命令：${sub}（查看帮助：./ops.sh worker --help）"
      ;;
  esac
}

file_checksum() {
  local target="$1"
  [[ -f "$target" ]] || { printf ''; return 0; }
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print $1}'
  else
    cksum "$target" | awk '{print $1 ":" $2}'
  fi
}

cmd_update() {
  local cloud_mode=0 worker_mode=0 skip_pull=0 force_install=0 skip_migrate=0 no_restart=0 no_build=0
  local cloud_services=()

  while (($# > 0)); do
    case "$1" in
      -h|--help|help)
        update_usage
        return 0
        ;;
      --cloud) cloud_mode=1; shift ;;
      --worker) worker_mode=1; shift ;;
      --skip-pull) skip_pull=1; shift ;;
      --install) force_install=1; shift ;;
      --skip-migrate) skip_migrate=1; shift ;;
      --no-restart) no_restart=1; shift ;;
      --no-build) no_build=1; shift ;;
      -*) fail "未知参数：$1（查看帮助：./ops.sh update --help）" ;;
      *) cloud_services+=("$1"); shift ;;
    esac
  done

  if ((cloud_mode)); then
    local cloud_args=()
    ((no_build)) && cloud_args+=(--no-build)
    ((skip_pull)) && cloud_args+=(--skip-pull)
    cmd_cloud update ${cloud_args[@]+"${cloud_args[@]}"} ${cloud_services[@]+"${cloud_services[@]}"}
    return 0
  fi

  ((${#cloud_services[@]} == 0)) || fail "本地 update 不接受额外位置参数：${cloud_services[*]}（云端更新请加 --cloud）"

  local lock_before="" lock_after=""
  if ((!skip_pull)); then
    command -v git >/dev/null 2>&1 || fail "缺少 git 命令。"
    if ! git diff --quiet || ! git diff --cached --quiet; then
      fail "当前工作区有未提交修改，已阻止 git pull。请先提交/暂存，或改用 ./ops.sh update --skip-pull 应用当前本地代码。"
    fi
    lock_before="$(file_checksum "$repo_dir/package-lock.json")"
    info "拉取最新代码（git pull --ff-only）…"
    git pull --ff-only
    lock_after="$(file_checksum "$repo_dir/package-lock.json")"
  fi

  if ((force_install)) || [[ "$lock_before" != "$lock_after" ]]; then
    info "安装/更新依赖（npm install）…"
    npm install
  fi

  if ((!skip_migrate)); then
    if ((!worker_mode)); then
      cmd_db up
    fi
    info "执行数据库迁移（npm run migrate:all）…"
    npm run migrate:all
  fi

  if ((!no_restart)); then
    if ((worker_mode)); then
      require_pm2
      [[ -f "$worker_ecosystem" ]] || fail "未找到配置文件：${worker_ecosystem}"
      info "构建服务产物（npm run build）…"
      npm run build
      info "重启/启动本机 PM2 Worker…"
      pm2 startOrRestart "$worker_ecosystem"
    else
      info "重启本地系统…"
      "$repo_dir/stop.sh"
      "$repo_dir/start.sh"
    fi
  fi

  info "更新完成。"
}

(($# >= 1)) || { usage; exit 0; }
command_name="$1"
shift

case "$command_name" in
  -h|--help|help)
    usage
    ;;
  start)
    "$repo_dir/start.sh" "$@"
    ;;
  stop)
    "$repo_dir/stop.sh" "$@"
    ;;
  restart)
    "$repo_dir/stop.sh" "$@"
    "$repo_dir/start.sh"
    ;;
  update)
    cmd_update "$@"
    ;;
  status)
    cmd_status
    ;;
  health)
    cmd_health
    ;;
  logs)
    view_log_file "$dev_log_file" "$@"
    ;;
  db)
    cmd_db "$@"
    ;;
  cloud)
    cmd_cloud "$@"
    ;;
  worker)
    cmd_worker "$@"
    ;;
  check)
    npm run typecheck && npm test
    ;;
  *)
    fail "未知命令：${command_name}（查看帮助：./ops.sh --help）"
    ;;
esac
