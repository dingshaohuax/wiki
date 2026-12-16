#!/usr/bin/env bash
# 由 Actions 通过 SSH 执行。只解开校验过的发布文件，生产配置始终留在服务器。
set -euo pipefail
umask 077
cd /opt/wiki
incoming=${1:?Missing release}
checksum=${2:?Missing SHA-256}
[[ $incoming =~ ^\.wiki-[0-9]+-[0-9]+\.tar\.gz$ && $checksum =~ ^[a-f0-9]{64}$ ]]
dir=$(mktemp -d /opt/wiki/.release.XXXXXXXX)
trap 'rm -f -- "$incoming"; rm -rf -- "$dir"' EXIT
printf '%s  %s\n' "$checksum" "$incoming" | sha256sum -c -
tar -xzf "$incoming" -C "$dir" dist/wiki deploy/native/wiki.service deploy/install-wiki.sh deploy/nginx_ui.py
bash "$dir/deploy/install-wiki.sh" --publish </dev/null
