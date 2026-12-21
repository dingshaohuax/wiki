#!/usr/bin/env bash
# bash deploy/test-deploy.sh。只在临时目录运行脚本副本，不需要 root、网络或 systemd。
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d /tmp/wiki-test.XXXXXXXX)
trap 'cd / && [[ $tmp == /tmp/wiki-test.???????? ]] && rm -rf -- "$tmp"' EXIT
trap 'echo "部署测试未通过，行号 $LINENO" >&2' ERR
pkg=$tmp/pkg
mkdir -p "$pkg"/{dist,deploy/native}
files=(deploy/{native/wiki.service,install-wiki.sh,nginx_ui.py})
for f in deploy/update-wiki.sh "${files[@]}"; do
  # 变量需要原样保留，让运行脚本的子进程展开。
  # shellcheck disable=SC2016
  sed -e 's/\r$//' -e 's/\$EUID/0/g' -e 's|/opt/wiki|$app|g' \
    -e 's|/etc/systemd/system|$units|g' -e 's|/opt/nginx|$app/nginx|g' "$f" > "$pkg/$f"
done
printf 'PGSQL_PARAMS="host=localhost password=REPLACE_DB_PASSWORD dbname=wiki"\n' > "$pkg/.env.example"
sed 's/REPLACE_DB_PASSWORD/test-only/' "$pkg/.env.example" > "$tmp/config"
printf 'ARTALK_SITE="Team Notes"\n' >> "$tmp/config"

# 非交互 Bash 会在执行发布入口和解包后的安装脚本前分别加载这些函数。
cat > "$tmp/mocks" <<'MOCKS'
id() { return 1; }
useradd() { :; }
chown() { :; }
chmod() { :; }
sleep() { :; }
docker() {
  [[ $1 == inspect && $4 == nginx-ui ]] || exit 92
  if [[ $scenario == invalid_gateway ]]; then echo '0.0.0.0'; else echo '172.18.0.1'; fi
}
python3() {
  [[ $* == 'deploy/nginx_ui.py' ]] || exit 93
  echo 'verify nginx' >> "$app/events"
  [[ $scenario != nginx_error ]]
}
install() {
  if [[ $1 == -d ]]; then mkdir -p "$app"; return; fi
  [[ $1 == -m && ( $4 == "$app"/* || $4 == "$units"/* ) ]] || exit 90
  cp "$3" "$4"
}
systemctl() {
  echo "$*" >> "$app/events"
  case "$*" in
    'restart wiki')
      [[ $scenario != startup_error ]] || return 1
      cp "$app/wiki" "$app/running" ;;
    'stop wiki') rm -f "$app/running" ;;
    'is-active --quiet wiki') [[ -s $app/running ]] ;;
    'daemon-reload'|'enable wiki'|'disable wiki') ;;
    *) exit 91 ;;
  esac
}
curl() {
  if [[ $scenario == unhealthy-* && $* == */api/"${scenario#unhealthy-}" ]] && grep -q "$scenario" "$app/running"; then
    echo "$scenario 503" >> "$app/events"
    echo 503
  else
    echo 200
  fi
}
MOCKS

run() {
  result=0
  env -i PATH=/usr/bin:/bin:/sbin HOME="$tmp" BASH_ENV="$tmp/mocks" \
    app="$app" units="$units" scenario="$scenario" bash "$@" > "$tmp/output" 2>&1 || result=$?
}
publish() {
  local archive=.wiki-123-1.tar.gz sha
  scenario=$1
  printf '#!/bin/sh\n# %s\n' "$scenario" > "$pkg/dist/wiki"
  chmod +x "$pkg/dist/wiki"
  tar -czf "$archive" -C "$pkg" dist/wiki "${files[@]}"
  sha=$(sha256sum "$archive" | cut -d' ' -f1)
  if [[ $scenario == bad_hash ]]; then printf invalid >> "$archive"; fi
  run -s -- "$archive" "$sha" < "$pkg/deploy/update-wiki.sh"
  [[ ! -e $archive ]]
}
for scenario in manual missing empty template startup_error release; do
  app=$tmp/$scenario/wiki
  units=$tmp/$scenario/system
  mkdir -p "$app" "$units"
  cd "$app"
  case $scenario in
    missing) ;;
    empty) : > .env ;;
    template) cp "$pkg/.env.example" .env ;;
    manual)
      printf '#!/bin/sh\n# manual\n' > "$pkg/dist/wiki"
      chmod +x "$pkg/dist/wiki"
      run "$pkg/deploy/install-wiki.sh"
      cmp .env "$pkg/.env.example"
      [[ ! -s events ]]
      cp "$tmp/config" .env
      run "$pkg/deploy/install-wiki.sh"
      [[ $result == 0 && -s running ]]
      cmp .env "$tmp/config"
      continue ;;
    *) cp "$tmp/config" .env ;;
  esac
  publish "$scenario"
  if [[ $scenario == release ]]; then
    [[ $result == 0 && -s $units/wiki.service ]]
    cmp running "$pkg/dist/wiki"
    cp wiki first
    publish republish
    [[ $result == 0 ]]
    cmp wiki.previous first
    cmp running "$pkg/dist/wiki"
    cp wiki good
    publish bad_hash
    [[ $result != 0 ]]
    cmp wiki good
    for api in library session; do
      publish "unhealthy-$api"
      [[ $result != 0 ]]
      grep -qx "unhealthy-$api 503" events
      cmp wiki good
      cmp running good
    done
    mkdir -p "$app/nginx/nginx/sites-available"
    cp "$units/wiki.service" original.service
    publish invalid_gateway
    [[ $result != 0 ]]
    cmp "$units/wiki.service" original.service
    cmp running good
    publish nginx_error
    [[ $result != 0 ]]
    grep -qx 'verify nginx' events
    cmp "$units/wiki.service" original.service
    cmp running good
    publish nginx_success
    [[ $result == 0 ]]
    grep -Fq 'ExecStart=/usr/bin/env HTTP_HOST=172.18.0.1 ' "$units/wiki.service"
    grep -Eq '^After=.* docker\.service$' "$units/wiki.service"
    grep -Fq "http://172.18.0.1:\${HTTP_PORT}/api/library" "$units/wiki.service"
    grep -Fq "http://172.18.0.1:\${HTTP_PORT}/api/session" "$units/wiki.service"
    cmp running "$pkg/dist/wiki"
    cmp .env "$tmp/config"
  elif [[ $scenario == startup_error ]]; then
    [[ $result != 0 && ! -e running && ! -e wiki && ! -e $units/wiki.service ]]
    grep -qx 'restart wiki' events
  else
    [[ $result != 0 && ! -s events && ! -e wiki ]]
  fi
done
echo 'Wiki 离线安装与发布测试通过'
