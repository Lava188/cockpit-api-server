#!/usr/bin/env bash
# Operator-reviewed Ubuntu/Debian UFW template; never runs during packaging.
set -euo pipefail
if [[ ${EUID} -ne 0 ]]; then echo 'Run as root after reviewing SSH recovery.' >&2; exit 1; fi
if [[ ${CONFIRM_PRIVATE_STAGING:-} != yes ]]; then echo 'Set CONFIRM_PRIVATE_STAGING=yes after confirming Tailscale SSH access and console recovery.' >&2; exit 1; fi
command -v tailscale >/dev/null
tailscale ip -4 >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw allow in on tailscale0 proto tcp to any port 22
ufw allow in on tailscale0 proto tcp to any port 443
ufw deny 3000/tcp
ufw deny 62509/tcp
ufw deny 5432/tcp
# Existing allow rules are not removed. Review ufw status numbered and remove
# public Gateway rules BEFORE enabling staging. Keep a trusted SSH recovery path.
ufw --force enable
ufw status verbose
