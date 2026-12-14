#!/usr/bin/env bash
# 由 GitHub Actions 在服务器现有的 Compose 目录中执行。
set -euo pipefail

incoming=${1:?Missing uploaded file}
checksum=${2:?Missing SHA-256}
[[ "$incoming" =~ ^\.wiki-[0-9]+-[0-9]+$ ]]
trap 'rm -f "$incoming"' EXIT
printf '%s  %s\n' "$checksum" "$incoming" | sha256sum -c -
test -s wiki
test -s .env.wiki
chmod 755 "$incoming"

restart_wiki() {
  docker compose up -d --build --no-deps zhiyu-wiki </dev/null
}

check_wiki() {
  # 通过本机 Nginx 访问主站，给容器重建和上游 DNS 缓存留出时间。
  local site=wiki.dingshaohua.com
  local opts=(--silent --max-time 3 --resolve "$site:443:127.0.0.1" -o /dev/null -w '%{http_code}')
  for attempt in {1..20}; do
    if [[ $(curl "${opts[@]}" "https://$site/") == 200 &&
          $(curl "${opts[@]}" "https://$site/api/library") == 200 ]]; then
      return 0
    fi
    sleep 2
  done
  return 1
}

mkdir -p backup
cp -p wiki backup/wiki.previous
mv -f "$incoming" wiki
if restart_wiki && check_wiki; then
  echo "Wiki 发布成功"
  exit 0
fi

echo "Wiki 发布失败，正在恢复上一版" >&2
cp -p backup/wiki.previous "$incoming"
mv -f "$incoming" wiki
if restart_wiki && check_wiki; then
  echo "已恢复上一版 Wiki" >&2
else
  echo "恢复失败，请检查 zhiyu-wiki 容器和 Nginx" >&2
fi
exit 1
