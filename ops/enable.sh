#!/bin/bash
# Run once on the Docker host from the reviewed checkout.
set -euo pipefail
[[ $EUID == 0 ]]
cd "$(dirname "$0")/.."
for exe in python3 docker systemctl openssl; do command -v "$exe" >/dev/null; done
test -f /root/sm-crm/docker-compose.yml
test -s /root/sm-crm/.env
bash -n ops/apply.sh
install -d -m 0700 /var/lib/sm-release /opt/sm-release
install -m 0600 ops/approval.py ops/apply.sh .github/workflows/approval.yml /opt/sm-release/
cat > /etc/systemd/system/sm-release.service <<'UNIT'
[Unit]
Description=Check owner-approved SM CRM release
After=docker.service network-online.target
[Service]
Type=oneshot
UMask=0077
ExecStart=/usr/bin/python3 /opt/sm-release/approval.py poll
TimeoutStartSec=infinity
UNIT
cat > /etc/systemd/system/sm-release.timer <<'UNIT'
[Unit]
Description=Poll approved SM CRM releases
[Timer]
OnActiveSec=1min
OnUnitInactiveSec=5min
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
touch /var/lib/sm-release/enabled
systemctl enable --now sm-release.timer
systemctl is-active sm-release.timer
