#!/usr/bin/env bash
# Runtime-only installer. No migrations, administrative credentials or networking changes.
set -euo pipefail
if [[ ${EUID} -ne 0 || $# -ne 1 || ${CONFIRM_RUNTIME_ONLY_RELEASE:-} != yes ]]; then echo 'Usage: sudo CONFIRM_RUNTIME_ONLY_RELEASE=yes bash release.sh /root-inbox/gateway-ID.tar.gz' >&2; exit 1; fi
node=/opt/cockpit-api-server-node/bin/node
npm=/opt/cockpit-api-server-node/bin/npm
[[ -x $node && -x $npm ]] || { echo 'Install reviewed Node ARM64 runtime first.' >&2; exit 1; }
[[ $($node -p 'process.versions.node.split(".")[0]') == 24 ]] || exit 1
getent passwd gateway >/dev/null
getent passwd gateway-mock >/dev/null
runtime=/etc/cockpit-api-server/runtime.env
[[ -f $runtime && ! -L $runtime && $(stat -c '%u:%a' "$runtime") == 0:600 ]] || { echo 'Require root-owned mode-600 runtime.env.' >&2; exit 1; }
artifact=$(realpath -- "$1")
[[ -f $artifact && $(stat -c '%u' "$artifact") == 0 ]] || exit 1
[[ $(stat -c '%u:%a' "$(dirname -- "$artifact")") == 0:700 ]] || { echo 'Release inbox must be root-owned mode 700.' >&2; exit 1; }
cd -- "$(dirname -- "$artifact")"
sha256sum -c -- "$(basename -- "$artifact").sha256"
release_id=$(basename -- "$artifact" .tar.gz)
[[ $release_id =~ ^gateway-[a-f0-9]{16}$ ]] || { echo 'Unexpected release name' >&2; exit 1; }
base=/opt/cockpit-api-server
target="$base/releases/$release_id"
[[ ! -e $target ]] || { echo 'Release already installed; inspect rather than overwrite.' >&2; exit 1; }
[[ ! -e $base/current || -L $base/current ]] || { echo 'current must be a managed symlink' >&2; exit 1; }
previous=$(readlink -f "$base/current" || true)
if [[ -n $previous ]]; then
  [[ $previous == "$base/releases/"* && -d $previous && -f $previous/deploy/mock.service.example ]] || { echo 'Prior release is not a compatible runtime kit; review recovery first.' >&2; exit 1; }
fi
[[ ! -e $base/current.next && ! -L $base/current.next ]] || exit 1
install -d -m 755 "$base/releases" "$target"
# Use only an independently reviewed tarball and matching checksum.
tar -tzf "$artifact" | awk '/(^\/|(^|\/)\.\.($|\/))/ {bad=1} END {exit bad}'
tar -xzf "$artifact" -C "$target" --no-same-owner --no-same-permissions
cd -- "$target"
"$node" scripts/verify-release.cjs "$target"
"$node" --env-file="$runtime" deploy/check-staging.cjs
install -d -m 755 /var/cache/cockpit-api-server
install -d -o gateway -g gateway -m 700 /var/cache/cockpit-api-server/npm
chown -R gateway:gateway "$target"
seal() { chown -R root:root "$target"; chmod -R u+rwX,go+rX,go-w "$target"; }
trap seal EXIT
runuser -u gateway -- env PATH="/opt/cockpit-api-server-node/bin:/usr/bin:/bin" \
  npm_config_cache=/var/cache/cockpit-api-server/npm "$npm" ci --omit=dev --ignore-scripts
seal
trap - EXIT
"$node" --env-file="$runtime" scripts/check-runtime.cjs
mock_mode=$($node --env-file="$runtime" -p 'process.env.UPSTREAM_BASE_URL === "http://127.0.0.1:62510/v1" ? "yes" : "no"')
[[ -n $previous || $mock_mode == yes ]] || { echo 'First installation must use the loopback mock.' >&2; exit 1; }
# Unit paths remain stable across reviewed releases; no administrative env file is installed.
install -m 644 deploy/gateway.service.example /etc/systemd/system/cockpit-api-gateway.service
install -m 644 deploy/mock.service.example /etc/systemd/system/cockpit-api-mock.service
systemd-analyze verify /etc/systemd/system/cockpit-api-gateway.service /etc/systemd/system/cockpit-api-mock.service
systemctl daemon-reload
rollback() {
  echo 'New release failed; reverting application artifact only.' >&2
  systemctl stop cockpit-api-gateway || true
  if [[ -n $previous && $previous == "$base/releases/"* && -d $previous ]]; then
    [[ ! -e $base/current.rollback && ! -L $base/current.rollback ]] || return 1
    ln -s "$previous" "$base/current.rollback"
    mv -Tf "$base/current.rollback" "$base/current"
    install -m 644 "$previous/deploy/gateway.service.example" /etc/systemd/system/cockpit-api-gateway.service
    install -m 644 "$previous/deploy/mock.service.example" /etc/systemd/system/cockpit-api-mock.service
    systemctl daemon-reload
    if [[ $mock_mode == yes ]]; then systemctl restart cockpit-api-mock; fi
    systemctl restart cockpit-api-gateway
  else
    systemctl stop cockpit-api-mock || true
    echo 'First installation failed; services stopped. Keep private access disabled.' >&2
  fi
}
ln -s "$target" "$base/current.next"
mv -Tf "$base/current.next" "$base/current"
if [[ $mock_mode == yes ]]; then
  if ! systemctl restart cockpit-api-mock; then rollback; exit 1; fi
  mock_ok=no
  for attempt in $(seq 1 20); do
    if curl -fsS --max-time 2 http://127.0.0.1:62510/health >/dev/null; then mock_ok=yes; break; fi
    sleep 1
  done
  if [[ $mock_ok != yes ]]; then rollback; exit 1; fi
fi
if ! systemctl restart cockpit-api-gateway; then rollback; exit 1; fi
for attempt in $(seq 1 30); do
  if curl -fsS --max-time 2 http://127.0.0.1:3000/health >/dev/null; then echo 'Runtime-only release liveness PASS; complete authenticated smoke before Serve.'; exit 0; fi
  sleep 1
done
rollback
exit 1
