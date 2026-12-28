#!/usr/bin/env bash
# These checks remove projects with all their volumes. Here: that they never remove one that was there
# before, for every name they use, and with or without the labels of Compose.
source "$(dirname "$0")/lib.sh"
mine=()
trap 'for v in "${mine[@]}"; do docker volume rm "$v" >/dev/null 2>&1; done; finish' EXIT
n=0
while read -r part name; do
  n=$((n + 1)); run=$WOMA_CT_RUN-g$n; p=woma-ct-$run-$name; v=${p}_files
  label=(--label "com.docker.compose.project=$p"); ((n % 2)) || label=()
  docker volume create "${label[@]}" "$v" >/dev/null && mine+=("$v")
  holds() { docker run --rm --network none --entrypoint sh -v "$v:/woma/files" "$WOMA_CT_IMAGE" -c "$1"; }
  holds 'echo kept >/woma/files/sentinel'
  mkdir -p "$WOMA_CT_LOGS/guard-$n"
  said=$(WOMA_CT_RUN=$run WOMA_CT_LOGS=$WOMA_CT_LOGS/guard-$n ./"$part.sh" 2>&1); rc=$?
  check "$part.sh stops at a volume of $name that was there" "~^1 FAIL +$p is there already.*FAILED" "$rc $(xargs <<<"$said")"
  check 'which keeps what was in it' kept "$(holds 'cat /woma/files/sentinel')"
  check 'and nothing else is left of it' '' "$(docker ps -aq --filter "name=woma-ct-$run"; docker network ls -q --filter "name=woma-ct-$run"; docker image ls -q "woma-ct-$run-*")"
done < <(sed -nE 's/^.*claim .*$/&/p' basic.sh sending.sh crash.sh recovery.sh together.sh upgrade.sh private.sh | grep -oE 'claim [a-z-]+' | awk '{print $2}' | sed -E 's/^(([a-z]+)(-[a-z])?)$/\2 \1/')
check 'every project that the checks use was tried' 10 "$n"
finished
