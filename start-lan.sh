#!/bin/bash
# 启动 DSH 多用户服务（局域网访问）
# 用法: ./start-lan.sh [端口号]
#
# DSH 监听 127.0.0.1，由 ops/relay.mjs 在局域网 IP 上做 TCP 转发，
# 这样成员入口（局域网 IP）与宿主入口（127.0.0.1）主机名不同，满足独立入口要求。
# 局域网 IP 变化时自动重启转发进程；插件在运行期会自动刷新成员入口地址。

set -uo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PROFILE="${DSH_LAN_PROFILE:-web}"
PORT="${1:-${DSH_LAN_PORT:-3080}}"
STATE="${DSH_LAN_STATE:-/tmp/dsh-lan-run}"
export DSH_LAN_STATE="$STATE"
LOG="$STATE/dsh.log"
mkdir -p "$STATE"

detect_ip() {
  node --input-type=module -e "
import { memberEntry } from '$ROOT/runtime/member-entry.mjs';
try {
  const url = new URL(memberEntry({ ownerOrigin: 'http://127.0.0.1:$PORT' }));
  console.log(url.hostname === '127.0.0.1' || url.hostname === 'localhost' ? '' : url.hostname);
} catch { console.log(''); }
"
}

LAN_IP="$(detect_ip)"
if [ -z "$LAN_IP" ]; then
  echo "错误: 未检测到可用的局域网 IPv4 地址" >&2
  exit 1
fi

echo "正在启动 DSH 多用户服务..."
echo "宿主监听: http://127.0.0.1:$PORT"
echo "局域网入口: http://$LAN_IP:$PORT/lan/"
echo ""

if [ -f "$STATE/relay.pid" ]; then kill "$(cat "$STATE/relay.pid")" 2>/dev/null || true; fi
if [ -f "$STATE/watcher.pid" ]; then kill "$(cat "$STATE/watcher.pid")" 2>/dev/null || true; fi
if [ -f "$STATE/dsh.pid" ]; then kill "$(cat "$STATE/dsh.pid")" 2>/dev/null || true; fi
sleep 1

cd "$HOME/.dsh/profiles/$PROFILE" || { echo "错误: 找不到 profile $PROFILE" >&2; exit 1; }
nohup dsh --profile "$PROFILE" --host 127.0.0.1 --port "$PORT" --no-open > "$LOG" 2>&1 &
echo $! > "$STATE/dsh.pid"

for i in $(seq 1 40); do
  if node -e "const s=require('net').connect($PORT,'127.0.0.1');s.on('connect',()=>{s.destroy();process.exit(0)});s.on('error',()=>process.exit(1))" 2>/dev/null; then break; fi
  sleep 0.5
done

start_relay() {
  nohup node "$ROOT/ops/relay.mjs" "$LAN_IP" "$PORT" > "$STATE/relay.log" 2>&1 &
  echo $! > "$STATE/relay.pid"
}
start_relay

(
  while true; do
    sleep 10
    current="$(detect_ip)"
    if [ -n "$current" ] && [ "$current" != "$LAN_IP" ]; then
      LAN_IP="$current"
      kill "$(cat "$STATE/relay.pid")" 2>/dev/null || true
      sleep 1
      start_relay
      echo "$(date '+%F %T') relay rebound to $LAN_IP" >> "$STATE/relay.log"
    fi
  done
) &
echo $! > "$STATE/watcher.pid"

sleep 1
if kill -0 "$(cat "$STATE/dsh.pid")" 2>/dev/null && kill -0 "$(cat "$STATE/relay.pid")" 2>/dev/null; then
  echo "✓ 服务已启动"
  echo "  本机:   http://localhost:$PORT/lan/"
  echo "  局域网: http://$LAN_IP:$PORT/lan/"
  echo "  日志:   $LOG"
else
  echo "✗ 服务启动失败，请查看日志: $LOG" >&2
  tail -20 "$LOG" >&2
  exit 1
fi
