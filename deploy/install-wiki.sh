#!/usr/bin/env bash
# 手动安装和 Actions 共用入口。只有手动安装会创建配置模板。
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
app=/opt/wiki
unit=/etc/systemd/system/wiki.service
mode=${1:-manual}
[[ $EUID == 0 ]] || { echo '请用 sudo bash deploy/install-wiki.sh' >&2; exit 1; }
[[ $mode == manual || $mode == --publish ]] || exit 2
test -s dist/wiki && test -s deploy/native/wiki.service || {
  echo '安装包不完整，请重新解压。' >&2
  exit 1
}
install -d -m 0755 "$app"
if [[ $mode == manual && ! -e $app/.env && ! -L $app/.env ]]; then
  install -m 0600 .env.example "$app/.env"
  echo "已创建 $app/.env，请填写生产配置后再次运行 bash deploy/install-wiki.sh。"
  exit 0
fi
[[ -f $app/.env && ! -L $app/.env && -s $app/.env ]] || {
  echo "请先创建并填写 $app/.env。" >&2
  exit 1
}
chown root:root "$app/.env"
chmod 600 "$app/.env"
if ! grep -Eq "^PGSQL_PARAMS=[\"']?[^[:space:]\"']" "$app/.env" || grep -q '^PGSQL_PARAMS=.*REPLACE_DB_PASSWORD' "$app/.env"; then
  echo "请先在 $app/.env 填写 PGSQL_PARAMS。" >&2
  exit 1
fi
command -v curl >/dev/null || { echo '请先安装 curl。' >&2; exit 1; }
work=$(mktemp -d "$app/.install.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
gateway=
if [[ $mode == --publish && -d /opt/nginx/nginx/sites-available ]]; then
  # nginx-ui 的回环地址属于它自己。只让 Wiki 监听这个代理网络的宿主机地址。
  gateway=$(docker inspect -f '{{(index .NetworkSettings.Networks "nginx_default").Gateway}}' nginx-ui)
  [[ $gateway =~ ^(10|172\.(1[6-9]|2[0-9]|3[01])|192\.168)\. && $gateway =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || {
    echo '未找到 nginx-ui 的内网网关。' >&2
    exit 1
  }
  # 机器重启时等网桥就绪。EnvironmentFile 可能指定了回环地址，程序和启动检查须使用同一网关。
  sed -e '/^After=/s/$/ docker.service/' \
      -e "s|^ExecStart=|ExecStart=/usr/bin/env HTTP_HOST=$gateway |" \
      -e "s|\${HTTP_HOST}|$gateway|g" deploy/native/wiki.service > "$work/wiki.service"
else
  cp deploy/native/wiki.service "$work/wiki.service"
fi

if ! id -u zhiyu-wiki >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin zhiyu-wiki
fi
install -m 0755 dist/wiki "$work/wiki"
if [[ -f $unit ]]; then cp -p "$unit" "$work/old.service"; fi
if [[ -f $app/wiki ]]; then cp -p "$app/wiki" "$work/old.wiki"; fi

rollback() {
  echo "发布失败，正在恢复 Wiki。请检查 $app/.env 和 journalctl -u wiki -n 30。" >&2
  systemctl stop wiki || true
  if [[ -f $work/old.service ]]; then
    cp -p "$work/old.service" "$unit"
  else
    systemctl disable wiki || true
    rm -f "$unit"
  fi
  if [[ -f $work/old.wiki ]]; then
    mv -f "$work/old.wiki" "$app/wiki"
  else
    rm -f "$app/wiki"
  fi
  systemctl daemon-reload
  if [[ -f $unit && -f $app/wiki ]]; then systemctl restart wiki; fi
  rm -rf -- "$work"
}

trap rollback EXIT
install -m 0644 "$work/wiki.service" "$unit"
mv -f "$work/wiki" "$app/wiki"
systemctl daemon-reload
systemctl enable wiki
systemctl restart wiki
systemctl is-active --quiet wiki
if [[ -n $gateway ]]; then
  python3 deploy/nginx_ui.py "$gateway"
elif [[ $mode == --publish ]]; then
  site=wiki.dingshaohua.com
  for path in / /api/library /api/session; do
    code=$(curl --silent --show-error --noproxy '*' --max-time 5 --resolve "$site:443:127.0.0.1" \
      -o /dev/null -w '%{http_code}' "https://$site$path")
    [[ $code == 200 ]] || { echo "$site$path HTTP $code" >&2; exit 1; }
  done
fi
trap 'rm -rf -- "$work"' EXIT
if [[ -f $work/old.wiki ]]; then mv -f "$work/old.wiki" "$app/wiki.previous"; fi
echo "Wiki 已启动。修改 $app/.env 后执行 systemctl restart wiki。"
