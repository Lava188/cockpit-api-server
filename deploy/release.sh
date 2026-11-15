#!/usr/bin/env bash
# Local-on-VPS installer. Does not modify firewall or start Nginx.
set -euo pipefail
if [[ ${EUID} -ne 0 || $# -ne 1 ]]; then echo 'Usage: sudo release.sh /reviewed/gateway-ID.tar.gz' >&2; exit 1; fi
artifact=$(realpath -- "$1")
cd -- "$(dirname -- "$artifact")"
sha256sum -c -- "$(basename -- "$artifact").sha256"
release_id=$(basename -- "$artifact" .tar.gz)
[[ $release_id =~ ^gateway-[a-f0-9]{16}$ ]] || { echo 'Unexpected release name' >&2; exit 1; }
base=/opt/cockpit-api-server
target="$base/releases/$release_id"
[[ ! -e $target ]] || { echo 'Release already installed; inspect rather than overwrite.' >&2; exit 1; }
install -d -m 755 "$base/releases" "$target"
# Use only an independently reviewed tarball and matching checksum.
tar -tzf "$artifact" | awk '/(^\/|(^|\/)\.\.($|\/))/ {bad=1} END {exit bad}'
tar -xzf "$artifact" -C "$target" --no-same-owner --no-same-permissions
cd -- "$target"
node -e 'const fs=require("node:fs"),p=require("node:path"),c=require("node:crypto"),m=require("./release-manifest.json"); for(const [f,h] of Object.entries(m.content)){if(c.createHash("sha256").update(fs.readFileSync(p.join(process.cwd(),f))).digest("hex")!==h)process.exit(1)} console.log("Release content hashes PASS")'
chown -R gateway:gateway "$target"
runuser -u gateway -- npm ci --omit=dev --ignore-scripts
chown -R root:root "$target"
chmod -R go-w "$target"
node --env-file=/etc/cockpit-api-server/runtime.env "$target/scripts/check-runtime.cjs"
node --env-file=/etc/cockpit-api-server/runtime.env --env-file=/etc/cockpit-api-server/admin.env "$target/dist/cli.js" migrate
previous=$(readlink -f "$base/current" || true)
[[ ! -e $base/current || -L $base/current ]] || { echo 'current must be a managed symlink' >&2; exit 1; }
rollback() {
  echo 'New release failed; reverting application artifact only.' >&2
  if [[ -n $previous && $previous == "$base/releases/"* && -d $previous ]]; then
    ln -s "$previous" "$base/current.rollback"
    mv -Tf "$base/current.rollback" "$base/current"
    systemctl restart cockpit-api-gateway
  fi
}
ln -s "$target" "$base/current.next"
mv -Tf "$base/current.next" "$base/current"
if ! systemctl restart cockpit-api-gateway; then rollback; exit 1; fi
for attempt in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3000/health >/dev/null; then echo 'Release liveness PASS; complete staging verification before traffic.'; exit 0; fi
  sleep 1
done
rollback
exit 1
