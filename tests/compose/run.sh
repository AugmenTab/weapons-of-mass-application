#!/usr/bin/env bash
# Checks deploy/personal the way it is run: real containers, made-up job boards, throwaway projects.
#   tests/compose/run.sh [basic|sending|crash|recovery|together|upgrade|private|guard|reading ...]
# One build first. Then the parts side by side, each in projects of its own (woma-ct-<this run>-*).
# Ends with 0 only when every part that was asked for ran to its end and passed something.
set -uo pipefail
cd "$(dirname "$0")"
WOMA_CT_RUN=${WOMA_CT_RUN:-$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')}
# Ten ports and ten small networks for this run, so that another one can go on beside it.
WOMA_CT_BASE=${WOMA_CT_BASE:-$((RANDOM % 24 * 10))}
WOMA_CT_LOGS=${WOMA_CT_LOGS:-$(mktemp -d)}
WOMA_CT_IMAGE=woma-ct-$WOMA_CT_RUN
export WOMA_CT_RUN WOMA_CT_BASE WOMA_CT_LOGS WOMA_CT_IMAGE
mkdir -p "$WOMA_CT_LOGS"
parts=("$@"); ((${#parts[@]})) || parts=(basic sending crash recovery together upgrade private guard reading)
if docker image inspect "$WOMA_CT_IMAGE" >/dev/null 2>&1; then echo "$WOMA_CT_IMAGE is there already"; exit 1; fi
docker build -q -t "$WOMA_CT_IMAGE" -f ../../deploy/personal/Dockerfile ../.. >"$WOMA_CT_LOGS/build.log" 2>&1 ||
  { cat "$WOMA_CT_LOGS/build.log"; exit 1; }
declare -A pid
trap 'docker rmi "$WOMA_CT_IMAGE" >/dev/null 2>&1' EXIT
trap 'kill "${pid[@]}" 2>/dev/null; wait; exit 130' INT TERM HUP
for p in "${parts[@]}"; do ./"$p.sh" >"$WOMA_CT_LOGS/$p.log" 2>&1 & pid[$p]=$!; done
passed=0; failed=0; bad=()
for p in "${parts[@]}"; do
  wait "${pid[$p]}"; rc=$?
  log=$WOMA_CT_LOGS/$p.log
  echo "== $p"; cat "$log"
  ok=$(grep -c '^PASS' "$log"); no=$(grep -c '^FAIL' "$log")
  passed=$((passed + ok)); failed=$((failed + no))
  # Each part says at its end that it got there. A crash, a kill or an empty part does not.
  if ((rc != 0 || no > 0 || ok == 0)) || [[ $(tail -n 1 "$log") != "$p.sh: all passed" ]]; then
    bad+=("$p (exit $rc, $ok passed, $no failed)")
  fi
done
echo "$passed passed, $failed failed, ${#parts[@]} parts. Logs: $WOMA_CT_LOGS"
((${#bad[@]})) || exit 0
printf 'NOT PASSED: %s\n' "${bad[@]}"
exit 1
