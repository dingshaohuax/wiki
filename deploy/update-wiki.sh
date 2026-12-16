#!/usr/bin/env bash
# GitHub Actions 通过 SSH 上传已打包的 Wiki，只替换程序。
set -euo pipefail
cd /opt/wiki

incoming=${1:?Missing uploaded file}
checksum=${2:?Missing SHA-256}
[[ "$incoming" =~ ^\.wiki-[0-9]+-[0-9]+$ ]]
trap 'rm -f "$incoming"' EXIT
printf '%s  %s\n' "$checksum" "$incoming" | sha256sum -c -
if [[ ! -x wiki || ! -s .env ]]; then
  echo '请先按 deploy/README.md 安装 wiki.service 并配置 /opt/wiki/.env' >&2
  exit 1
fi
chmod 755 "$incoming"

restart_wiki() {
  systemctl restart wiki </dev/null || return 1
  # 通过服务器自己的 Nginx 检查首页和数据库接口。
  local site=wiki.dingshaohua.com
  local opts=(--silent --max-time 3 --resolve "$site:443:127.0.0.1" -o /dev/null -w '%{http_code}')
  for attempt in {1..20}; do
    systemctl is-active --quiet wiki || return 1
    if [[ $(curl "${opts[@]}" "https://$site/") == 200 &&
          $(curl "${opts[@]}" "https://$site/api/library") == 200 ]]; then
      return 0
    fi
    sleep 2
  done
  return 1
}

cp -p wiki wiki.previous
mv -f "$incoming" wiki
if restart_wiki; then
  echo "Wiki 发布成功"
  exit 0
fi

echo "Wiki 发布失败，正在恢复上一版" >&2
cp -p wiki.previous "$incoming"
mv -f "$incoming" wiki
if restart_wiki; then
  echo "已恢复上一版 Wiki" >&2
else
  echo "恢复失败，请查看 journalctl -u wiki -n 50 和 Nginx 日志" >&2
fi
exit 1
