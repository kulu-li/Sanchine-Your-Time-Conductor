#!/usr/bin/env bash
set -euo pipefail

# Restore the initial v1 release and the last v1 database backup.
BUNDLE_URL="${BUNDLE_URL:-https://fastly.jsdelivr.net/gh/kulu-li/Sanchine-Your-Time-Conductor@deploy-v1/sancine-v1-initial.tar.gz}"
APP_DIR="/opt/sancine"
TMP_DIR="/tmp/sancine-v1-restore"

if [ "$(id -u)" -ne 0 ]; then
  echo "请用 sudo 运行。" >&2
  exit 1
fi
if [ -z "$BUNDLE_URL" ]; then
  echo "BUNDLE_URL 没有设置。" >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "服务器没有 node。" >&2
  exit 1
fi

shopt -s nullglob
backups=("$APP_DIR"/data/backups/app-before-update-*.db)
if [ ${#backups[@]} -eq 0 ]; then
  echo "没有找到 v1 备份：$APP_DIR/data/backups/app-before-update-*.db" >&2
  echo "没有改任何文件，当前服务仍在运行。" >&2
  exit 1
fi

V1_DB=""
BEST=0
for file in "${backups[@]}"; do
  result=$(node --input-type=module - "$file" <<'NODE' 2>/dev/null || true
import { DatabaseSync } from "node:sqlite";
const file = process.argv[2];
try {
  const db = new DatabaseSync(file);
  const row = db.prepare("SELECT schema_version, length(tasks_json) AS n FROM workspace_state LIMIT 1").get();
  db.close();
  if (row && Number(row.schema_version) === 1) console.log(`1:${Number(row.n) || 0}`);
} catch {}
NODE
)
  case "$result" in
    1:*)
      n=${result#*:}
      if [ "$n" -gt "$BEST" ]; then
        BEST=$n
        V1_DB="$file"
      fi
      ;;
  esac
done

if [ -z "$V1_DB" ]; then
  echo "找到的备份里没有 schema v1 数据库。" >&2
  echo "没有改任何文件，当前服务仍在运行。" >&2
  printf '备份：%s\n' "${backups[@]}" >&2
  exit 1
fi

echo "将使用 v1 备份：$V1_DB"
echo "任务 JSON 大小：$BEST bytes"

curl -fsSL "$BUNDLE_URL" -o /tmp/sancine-v1.tar.gz
rm -rf "$TMP_DIR"
mkdir -p "$TMP_DIR"
tar -xzf /tmp/sancine-v1.tar.gz -C "$TMP_DIR"
rm -f /tmp/sancine-v1.tar.gz
if [ ! -f "$TMP_DIR/server/app.mjs" ] || [ ! -f "$TMP_DIR/dist/index.html" ]; then
  echo "v1 代码包不完整，未停止服务。" >&2
  exit 1
fi

mkdir -p "$APP_DIR/data/backups"
systemctl stop sancine.service || true

STAMP=$(date +%Y%m%d-%H%M%S)
if [ -f "$APP_DIR/data/app.db" ]; then
  cp -p "$APP_DIR/data/app.db" "$APP_DIR/data/backups/app-before-v1-revert-$STAMP.db"
fi

rm -f "$APP_DIR/data/app.db-wal" "$APP_DIR/data/app.db-shm"
cp -p "$V1_DB" "$APP_DIR/data/app.db"
rm -f "$APP_DIR/data/app.db-wal" "$APP_DIR/data/app.db-shm"

mkdir -p "$APP_DIR/dist" "$APP_DIR/server" "$APP_DIR/schema"
cp -R "$TMP_DIR/dist/." "$APP_DIR/dist/"
cp -R "$TMP_DIR/server/." "$APP_DIR/server/"
cp -R "$TMP_DIR/schema/." "$APP_DIR/schema/"
cp "$TMP_DIR/package.json" "$APP_DIR/package.json" 2>/dev/null || true
chown -R sancine:sancine "$APP_DIR"
systemctl start sancine.service

for _ in $(seq 1 40); do
  if curl -fsS http://127.0.0.1:8787/api/health >/dev/null 2>&1; then
    echo
    echo "已恢复初版 v1。"
    echo "https://sanchine.xyz"
    echo "v2 数据库备份：$APP_DIR/data/backups/app-before-v1-revert-$STAMP.db"
    exit 0
  fi
  sleep 1
done

echo "初版服务没有按时启动，请检查：" >&2
systemctl status sancine.service --no-pager || true
journalctl -u sancine.service -n 50 --no-pager || true
exit 1
