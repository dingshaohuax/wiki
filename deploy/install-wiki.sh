#!/usr/bin/env bash
# 在解压后的安装包中运行。配置只在首次安装时创建。
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
app=/opt/wiki
[[ $EUID == 0 ]] || { echo '请用 sudo bash deploy/install-wiki.sh' >&2; exit 1; }
test -s dist/wiki && test -s deploy/native/wiki.service && test -s .env.example || {
  echo '安装包不完整，请重新解压。' >&2
  exit 1
}
install -d -m 0755 "$app"
if [[ ! -e $app/.env ]]; then
  install -m 0600 .env.example "$app/.env"
  echo "已创建 $app/.env，请填写生产配置后再次运行 bash deploy/install-wiki.sh。"
  exit 0
fi
if ! grep -Eq '^PGSQL_PARAMS=.+' "$app/.env" || grep -q '^PGSQL_PARAMS=.*REPLACE_DB_PASSWORD' "$app/.env"; then
  echo "请先在 $app/.env 填写 PGSQL_PARAMS。" >&2
  exit 1
fi
command -v curl >/dev/null || { echo '请先安装 curl。' >&2; exit 1; }
if ! id -u zhiyu-wiki >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin zhiyu-wiki
fi
chown root:root "$app/.env"
chmod 600 "$app/.env"
install -m 0644 deploy/native/wiki.service /etc/systemd/system/wiki.service
install -m 0755 dist/wiki "$app/wiki.next"
if [[ -x $app/wiki ]]; then cp -p "$app/wiki" "$app/wiki.previous"; fi
mv -f "$app/wiki.next" "$app/wiki"
systemctl daemon-reload
systemctl enable wiki
if ! systemctl restart wiki; then
  echo "启动失败，请检查 $app/.env 和 journalctl -u wiki -n 30。" >&2
  exit 1
fi
echo "Wiki 已启动。修改 $app/.env 后执行 systemctl restart wiki。"
