#!/usr/bin/env bash
# Install a per-user read-only timer. No mailbox, model, browser or dispatch command.
set -euo pipefail
cd "$(dirname "$0")/.."
worker=$(pwd -P)
node=$(command -v node)
[[ "$worker" =~ ^/[A-Za-z0-9_./-]+$ && "$node" =~ ^/[A-Za-z0-9_./-]+$ ]] || exit 1
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$unit_dir"
cd "$unit_dir"
for unit in woma-scan.service woma-scan.timer; do
  if [[ -e "$unit" || -L "$unit" ]]; then echo "$unit already exists" >&2; exit 1; fi
done
set -C
cat > woma-scan.service <<EOF
[Unit]
Description=Read configured public job feeds and local alerts
[Service]
Type=oneshot
WorkingDirectory=$worker
Environment=WMA_MODE=legacy
ExecStart=$node --import tsx pilot/run.ts scan
UMask=0077
NoNewPrivileges=yes
EOF
cat > woma-scan.timer <<EOF
[Unit]
Description=Daily WoMA discovery
[Timer]
OnCalendar=*-*-* 08:00:00
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now woma-scan.timer
