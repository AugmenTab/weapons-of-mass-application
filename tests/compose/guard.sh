#!/usr/bin/env bash
# These checks remove projects with all their volumes. Here: that they never remove one that was there
# before, for every name they use, and with or without the labels of Compose. That holds for this
# part as well, which makes volumes to try it with.
source "$(dirname "$0")/lib.sh"
cd "$HERE" || exit 1
SEAL=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
sealed() { [[ $(docker volume inspect -f '{{index .Labels "woma.guard"}}' "$1" 2>/dev/null) == "$SEAL" ]]; }
mine=()
# make NAME [LABEL...]: a volume that this process made just now. `volume create` is content with one
# that is there, so only the seal tells, and nothing is written before it was seen.
make() {
  local v=$1 there; shift
  there=$(docker volume ls -q --filter "name=^$v\$") || { echo 'FAIL  docker does not say which volumes there are'; exit 1; }
  [[ -z $there ]] && docker volume create --label "woma.guard=$SEAL" "$@" "$v" >/dev/null && sealed "$v" ||
    { echo "FAIL  $v is there already, and it is not from this run. It was left alone"; exit 1; }
  mine+=("$v")
}
holds() { sealed "$1" && docker run --rm --network none --entrypoint sh -v "$1:/woma/files" "$WOMA_CT_IMAGE" -c "$2"; }
trap 'rc=$?; for v in "${mine[@]}"; do sealed "$v" && docker volume rm "$v" >/dev/null 2>&1; done; (exit $rc); finish' EXIT

# First this part itself, which ends as soon as it finds what was there.
if [[ -z ${WOMA_CT_INNER:-} ]]; then
again=$WOMA_CT_RUN-n; v=woma-ct-$again-g1-basic_files; make "$v"; holds "$v" 'echo kept >/woma/files/sentinel'
mkdir -p "$WOMA_CT_LOGS/guard-0"
said=$(WOMA_CT_INNER=1 WOMA_CT_RUN=$again WOMA_CT_LOGS=$WOMA_CT_LOGS/guard-0 ./guard.sh 2>&1); rc=$?
check 'this part stops at a volume that was there too' "~^1 FAIL +$v is there already.*FAILED" "$rc $(xargs <<<"$said")"
check 'and keeps what was in it' kept "$(holds "$v" 'cat /woma/files/sentinel')"
fi

n=0
while read -r part name; do
  n=$((n + 1)); run=$WOMA_CT_RUN-g$n; p=woma-ct-$run-$name; v=${p}_files
  label=(--label "com.docker.compose.project=$p"); ((n % 2)) || label=()
  make "$v" "${label[@]}"
  holds "$v" 'echo kept >/woma/files/sentinel'
  mkdir -p "$WOMA_CT_LOGS/guard-$n"
  said=$(WOMA_CT_RUN=$run WOMA_CT_LOGS=$WOMA_CT_LOGS/guard-$n ./"$part.sh" 2>&1); rc=$?
  check "$part.sh stops at a volume of $name that was there" "~^1 FAIL +$p is there already.*FAILED" "$rc $(xargs <<<"$said")"
  check 'which keeps what was in it' kept "$(holds "$v" 'cat /woma/files/sentinel')"
  check 'and nothing else is left of it' '' "$(docker ps -aq --filter "name=woma-ct-$run"; docker network ls -q --filter "name=woma-ct-$run"; docker image ls -q "woma-ct-$run-*")"
done < <(sed -nE 's/^.*claim .*$/&/p' basic.sh sending.sh crash.sh recovery.sh together.sh upgrade.sh private.sh | grep -oE 'claim [a-z-]+' | awk '{print $2}' | sed -E 's/^(([a-z]+)(-[a-z])?)$/\2 \1/')
check 'every project that the checks use was tried' 10 "$n"
finished
