#!/usr/bin/env bash
set -euo pipefail
umask 077
archive="$1"
release="$2"
[[ "$archive" == "/tmp/taskdesk-${release}.tgz" && "$release" =~ ^[0-9]{14}-[a-f0-9]{8}$ ]]
base=/data/app/taskdesk
pm_config="$base/ecosystem.config.cjs"
vhost=/etc/nginx/conf.d/api-erpapp.conf
snippet=/etc/nginx/snippets/taskdesk.conf
include_line='    include /etc/nginx/snippets/taskdesk.conf;'

if [[ -d "$base" && ! -f "$base/.taskdesk" ]]; then
  echo '现有 TaskDesk 同名目录归属未知'
  exit 1
fi
install -d -m 700 "$base" "$base/releases"
touch "$base/.taskdesk"
exec 9>"$base/.deploy-lock"
flock -n 9
dest="$base/releases/$release"
mkdir "$dest"
old="$(readlink "$base/current" || true)"
started=0
switched=0
changed_nginx=0
snippet_created=0
backup="$base/api-erpapp.$release.bak"
nxt="$base/api-erpapp.$release.next"
cleanup() {
  local result=$?
  trap - EXIT
  if (( result != 0 )); then
    if (( changed_nginx )); then
      cp -p "$backup" "$vhost"
      nginx -t && systemctl reload nginx || true
    fi
    if (( snippet_created )); then rm -f "$snippet"; fi
    if (( switched )); then
      if [[ -n "$old" ]]; then
        ln -sfn "$old" "$base/current"
        pm2 startOrRestart "$pm_config" --only taskdesk-api >/dev/null || true
      else
        if (( started )); then pm2 delete taskdesk-api >/dev/null || true; fi
        rm -f "$base/current"
      fi
    fi
  fi
  rm -f "$archive" "$nxt"
  exit "$result"
}
trap cleanup EXIT

if [[ -z "$old" ]] && ss -ltnH 'sport = :3412' | grep -q .; then
  echo '端口 3412 已被占用'
  exit 1
fi
tar -xzf "$archive" -C "$dest"
(
  cd "$dest"
  npm ci --omit=dev --no-audit --no-fund
  node deploy/bootstrap.mjs
)
install -m 600 "$dest/deploy/ecosystem.config.cjs" "$pm_config"
ln -s "$dest" "$base/current.next"
mv -Tf "$base/current.next" "$base/current"
switched=1
started=1
pm2 startOrRestart "$pm_config" --only taskdesk-api >/dev/null
ready=0
for attempt in {1..20}; do
  if curl -fsS --max-time 2 http://127.0.0.1:3412/health; then
    echo
    ready=1
    break
  fi
  sleep 1
done
[[ "$ready" == 1 ]]

if [[ ! -f "$snippet" ]]; then
  install -m 644 "$dest/deploy/taskdesk.nginx.conf" "$snippet"
  snippet_created=1
else
  cmp -s "$dest/deploy/taskdesk.nginx.conf" "$snippet" || {
    echo '现有 TaskDesk 反代配置与发布版本不同'
    exit 1
  }
fi
include_count="$(grep -Fc "$include_line" "$vhost" || true)"
if [[ "$include_count" == 0 ]]; then
  [[ "$(grep -Ec '^[[:space:]]*include /etc/nginx/snippets/aiagent[.]conf;' "$vhost")" == 2 ]]
  cp -p "$vhost" "$backup"
  awk -v new="$include_line" '{print} /^[[:space:]]*include \/etc\/nginx\/snippets\/aiagent[.]conf;/ {print new}' "$backup" > "$nxt"
  cmp -s "$backup" "$vhost"
  changed_nginx=1
  cat "$nxt" > "$vhost"
  nginx -t
  systemctl reload nginx
else
  [[ "$include_count" == 2 ]]
fi
ready=0
for attempt in {1..14}; do
  if response="$(curl -fsS --max-time 4 --resolve api-erpapp.escnsoft.com:443:127.0.0.1 https://api-erpapp.escnsoft.com/taskdesk/health 2>/dev/null)" &&
     [[ "$response" == *'"service":"taskdesk"'* ]]; then
    printf '%s\n' "$response"
    ready=1
    break
  fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then
  grep -nF 'taskdesk.conf' "$vhost" >&2 || true
  echo 'TaskDesk HTTPS 反代未就绪' >&2
  exit 1
fi
curl -fsS --retry 2 --max-time 8 https://api-erpapp.escnsoft.com/taskdesk/health
echo
curl -fsS --retry 2 --max-time 8 https://api-erpapp.escnsoft.com/aiagent/health >/dev/null
install -m 644 "$dest/deploy/taskdesk-pm2.service" /etc/systemd/system/taskdesk-pm2.service
systemctl daemon-reload
systemctl enable taskdesk-pm2.service
echo 'TaskDesk API 部署完成'
