#!/usr/bin/env bash
# Run in an isolated local container, with deploy/ mounted read-only at /review.
set -euo pipefail
case ${1:-} in
  bash)
    for file in /review/*.sh; do bash -n "$file"; done
    printf '%s\n' 'Bash syntax PASS'
    ;;
  nginx)
    qa=$(mktemp -d)
    mkdir -p "$qa/tls" "$qa/logs" /var/log/nginx /var/cache/nginx
    openssl req -x509 -newkey rsa:2048 -nodes -subj /CN=gateway-staging.test.ts.net -keyout "$qa/tls/privkey.pem" -out "$qa/tls/fullchain.pem" -days 1 >/dev/null 2>&1
    sed -e s/TAILSCALE_VPS_IP/127.0.0.1/g -e s/TAILNET/test/g -e "s,/etc/cockpit-api-server/tls,$qa/tls,g" /review/nginx.conf.example > "$qa/staging.conf"
    printf 'user root root;\nerror_log stderr warn;\npid %s/nginx.pid;\nevents {}\nhttp { include %s/staging.conf; }\n' "$qa" "$qa" > "$qa/nginx.conf"
    nginx -t -c "$qa/nginx.conf" -p "$qa"
    ;;
  *) echo 'Usage: validate-deploy.sh bash|nginx' >&2; exit 1 ;;
esac
