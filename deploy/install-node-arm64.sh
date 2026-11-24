#!/usr/bin/env bash
# Explicit operator action only; never called automatically by release.sh.
set -euo pipefail
[[ ${EUID} -eq 0 && $(uname -s) == Linux && $(uname -m) == aarch64 ]] || { echo 'Require root on Linux ARM64.' >&2; exit 1; }
version=24.22.3
destination="/opt/node-v${version}-linux-arm64"
link=/opt/cockpit-api-server-node
[[ ! -e $destination && ! -e $link && ! -L $link ]] || { echo 'Existing Node installation; inspect rather than overwrite.' >&2; exit 1; }
for command in curl tar xz sha256sum; do command -v "$command" >/dev/null; done
work=$(mktemp -d /tmp/gateway-node.XXXXXXXX)
trap 'rm -f -- "$work/SHASUMS256.txt" "$work/node-v24.22.3-linux-arm64.tar.xz"; rmdir -- "$work"' EXIT
archive="node-v${version}-linux-arm64.tar.xz"
cd "$work"
curl --fail --location --proto '=https' --tlsv1.2 -o "$archive" "https://nodejs.org/dist/v${version}/${archive}"
curl --fail --location --proto '=https' --tlsv1.2 -o SHASUMS256.txt "https://nodejs.org/dist/v${version}/SHASUMS256.txt"
grep -F "  $archive" SHASUMS256.txt | sha256sum --check -
tar -xJf "$archive" -C /opt --no-same-owner
chown -R root:root "$destination"
chmod -R go-w "$destination"
"$destination/bin/node" -e 'if(process.arch!=="arm64"||process.versions.node!=="24.22.3")process.exit(1)'
ln -s "$destination" "$link"
echo 'Node 24.22.3 ARM64 installation PASS; checksum verified over official HTTPS.'
