#!/usr/bin/env bash
# Checks deploy/personal the way it is run: real containers, made-up job boards, throwaway projects.
#   tests/compose/run.sh [basic|sending|crash|recovery|upgrade ...]
# One build first. Then the parts side by side, each in a project of its own (woma-ct-*).
set -uo pipefail
cd "$(dirname "$0")"
export WOMA_CT_IMAGE=woma-ct WOMA_CT_LOGS=${WOMA_CT_LOGS:-$(mktemp -d)}
mkdir -p "$WOMA_CT_LOGS"
docker build -q -t "$WOMA_CT_IMAGE" -f ../../deploy/personal/Dockerfile ../.. >"$WOMA_CT_LOGS/build.log" 2>&1 ||
  { cat "$WOMA_CT_LOGS/build.log"; exit 1; }
parts=("${@:-}"); [[ -n ${parts[0]} ]] || parts=(basic sending crash recovery upgrade)
for p in "${parts[@]}"; do ./"$p.sh" >"$WOMA_CT_LOGS/$p.log" 2>&1 & done
wait
for p in "${parts[@]}"; do echo "== $p"; cat "$WOMA_CT_LOGS/$p.log"; done
echo "$(cat "$WOMA_CT_LOGS"/*.log | grep -c '^PASS') passed, $(cat "$WOMA_CT_LOGS"/*.log | grep -c '^FAIL') failed. Logs: $WOMA_CT_LOGS"
! grep -q 'FAILED$\|^FAIL' "$WOMA_CT_LOGS"/*.log
