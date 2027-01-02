#!/usr/bin/env bash
# Codex reads what the rules cannot, through the commands the owner uses. The CLI is a stand-in
# (reading.yaml), so nothing here shows that OpenAI answers: see docs/personal/inference.md.
source "$(dirname "$0")/lib.sh"
MORE=(-f "$HERE/reading.yaml"); claim reading 9
evaluation() { "${C[@]}" run --rm -T evaluation "$@" </dev/null 2>>"$LOG"; }
said() { evaluation "$@" | tr -s '\n ' ' '; }
how() { dc exec -T codex sh -c 'cat >/codex/how.json' <<<"$1"; }
calls() { dc exec -T codex sh -c 'grep -c "^exec" /codex/calls 2>/dev/null || true'; }
asked() { dc exec -T codex sh -c 'cat /codex/calls 2>/dev/null | wc -l'; }
line() { sed -n "s/^$1 *//p"; }
DUTY='Every other Thursday night the pager is yours.'
PERMIT=(allow --no-credits --reload-off --calls 40 --per-day 40 --days 3 --model m-1)

# --- the real CLI first, as shipped, with no sign-in and no way to OpenAI
MORE=(); to reading 9; dc up -d --no-build >/dev/null
probe signin >/dev/null; probe profile >/dev/null; probe nopager >/dev/null
settings 03:00 | dc run --rm -T admin set-settings >/dev/null
probe set "{\"more\":[6],\"extra\":[\"$DUTY\"]}" >/dev/null
again >/dev/null
check 'a posting with a sentence that no rule can read stays open' '{"action":"review","because":[]}' "$(probe decided 'Backend Engineer')"
check 'the image has the CLI that was checked' 'codex-cli 0.157.0' "$(dc exec -T codex codex --version)"
check 'without a permission nothing is sent, and it says why' '~^nothing was sent: offline' "$(said run)"
check 'the state says so too, and what waits' '~state offline .*postings [0-9]+ open, [1-9][0-9]* with passages that nobody read calls none' "$(said status)"
check 'a permission needs both confirmations' '~look at your ChatGPT account first' "$(piped evaluation allow --calls 4 --per-day 4 --days 1 --model m-1 </dev/null | tr '\n' ' ')"
check 'and is bounded' '~--calls has to be a whole number' "$(piped evaluation allow --no-credits --reload-off --calls 9999999 --per-day 4 --days 1 --model m-1 </dev/null | tr '\n' ' ')"
check 'given, it is ready and has used nothing' '~state ready .*0 of 40 calls' "$(said "${PERMIT[@]}")"
check 'the real CLI, not signed in, runs nothing' '~^calls 0 .*ended billing unverified' "$(said run)"

# --- the walls
out() { dc exec -T "$1" node -e 'fetch(process.argv[1],{signal:AbortSignal.timeout(2500)}).then((r)=>console.log("answers "+r.status),()=>console.log("no way"))' "$2"; }
check 'the CLI has no way out by itself' 'no way' "$(out codex http://1.1.1.1)"
check 'nor to the database' '~ENOTFOUND|EAI_AGAIN' "$(dc exec -T codex node -e 'require("net").connect(5432,"postgres").on("error",(e)=>console.log(e.code)).on("connect",()=>{console.log("REACHED");process.exit()})')"
line_to() { dc exec -T codex node -e 'const r=require("http").request({host:"codex-gate",port:3128,method:"CONNECT",path:process.argv[1]});r.on("connect",(m)=>{console.log(m.statusCode);process.exit()});r.on("error",()=>{console.log("closed");process.exit()});r.end()' "$1"; }
check 'the gate refuses the address that sells by the token, and any other' '403 403 403' "$(line_to api.openai.com:443) $(line_to example.com:443) $(line_to chatgpt.com:80)"
finds() { dc exec -T "$1" node -e 'require("net").connect(4400,"codex").on("error",()=>console.log("no way")).on("connect",()=>{console.log("REACHED");process.exit()})'; }
check 'the app and discovery cannot ask the CLI' 'no way no way' "$(finds app) $(finds discovery-schedule)"
check 'nobody else has the sign-in' 'codex' "$("${C[@]}" --profile '*' config --format json 2>/dev/null | dc exec -T app node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>console.log(Object.entries(JSON.parse(t).services).filter(([,s])=>(s.volumes??[]).some(v=>v.source==="codex")).map(([n])=>n).join(" ")))')"

# --- a stand-in for the CLI from here on
MORE=(-f "$HERE/reading.yaml"); to reading 9; dc up -d --no-build --wait codex >/dev/null
how '{}'
check 'nobody signed in: the account is asked, nothing is run' '~^calls 0 .*ended billing unverified' "$(said run)"
check 'and no process was started for a posting' 0 "$(calls)"
how '{"signed_in":true}'
check 'a run keeps to its own limit, with much left of the permission' '~^calls 1 .*ended limit reached' "$(said run --calls 1)"
check 'and no more processes were started' 1 "$(calls)"
first=$(evaluation run)
check 'signed in, the posting is read' '~^[1-9]' "$(line calls <<<"$first")"
check 'and what was read decides it' '~1 review > reject' "$(line evaluations <<<"$first")"
check 'the page of the lead shows the sentence it rests on' "{\"action\":\"reject\",\"because\":[\"$DUTY\"]}" "$(probe decided 'Backend Engineer')"
check 'a stand-in for the CLI is not taken for the real one' '~^not shown for this image' "$(said proof)"
made=$(calls)
check 'every call is on record, with the posting it was for' "$made" "$(sql "select count(*) from inference_calls c join lead_observations o on o.id = c.observation_id where c.outcome = 'done' and c.model = 'm-1'")"
check 'the state says that it works' '~state active .*last reply 20' "$(said status)"
check 'asked again, nothing is sent, and it says why' '~^calls 0 .*every open posting was looked at' "$(said run)"
check 'and no process was started' "$made" "$(calls)"

# --- the text changes
probe set '{"more":[6],"extra":["We like tea."]}' >/dev/null; again >/dev/null
check 'another text: what was read in the old one no longer counts' '{"action":"review","because":[]}' "$(probe decided 'Backend Engineer')"
how '{"signed_in":true,"quota":true}'
check 'with the usage of the plan spent it stops' '~^calls 1 .*ended quota exhausted' "$(said run)"
dc restart codex >/dev/null; dc up -d --no-build --wait codex >/dev/null; how '{"signed_in":true}'
check 'and stays so, also after a restart' '~state paused .*1 quota exhausted' "$(said status)"
check 'until the owner says so' '~^calls 0 ' "$(said run)"
check 'who has it tried once more' '~^1 waiting' "$(evaluation resume)"
check 'then the new text is read and cleared' '~1 review > continue' "$(said run)"
check 'which the page shows' '{"action":"continue","because":[]}' "$(probe decided 'Backend Engineer')"

# --- stop, and credits
probe set '{"more":[6],"extra":["We like tea.","We like cake."]}' >/dev/null; again >/dev/null
admin stop >/dev/null; before=$(asked)
check 'with stop on nothing is asked' "~^nothing was sent: blocked. STOP" "$(said run)"
check 'not even the account, and the service refuses too' "$before 403" "$(asked) $(dc exec -T codex node -e 'fetch("http://127.0.0.1:4400/run",{method:"POST",body:"{}"}).then((r)=>console.log(r.status))')"
admin resume >/dev/null
made=$(calls); how '{"signed_in":true,"balance":"5"}'
check 'credits on the account: nothing is run' '~^calls 0 .*ended paid overflow' "$(said run)"
check 'and the permission is over' "~state blocked .*credits were seen on the account" "$(said status)"
how '{"signed_in":true}'
check 'also when they are gone again' "~^nothing was sent: blocked" "$(said run)"
check 'no process was started in all this' "$made" "$(calls)"
evaluation "${PERMIT[@]}" >/dev/null
check 'a permission ends when the owner says so' 'ended' "$(evaluation disable)"

# --- what public pages say about an employer: collected, read, compared, and off until reviewed
give() { "${C[@]}" run --rm -T evaluation "$@" 2>&1 | grep -vE '^ *(Container|Network|Volume) ' | tr -s '\n ' ' '; }
STANDARD='{"schema":"woma.research-standard/1","readers":["employer-read/1"],"max_age_days":90,"employer_pages":1,"independent_publishers":1,"requirements":[{"category":"neutral_a","counts":["gambling"],"needs":[{"subject":"business","by":"statement"}]}]}'
check 'the named pages are collected, and one that is not there is said' '~Alder Example: 2 pages, 1 (not found|unavailable)' "$(dc run --rm -T discovery research </dev/null)"
check 'asked again so soon, nothing is collected' '~nothing to collect' "$(dc run --rm -T discovery research </dev/null)"
check 'collected pages wait, and research decides nothing' '~standard off.*Alder Example: 3 pages, 0 statements, collected/1' "$(said research)"
evaluation "${PERMIT[@]}" >/dev/null
check 'then they are read' '~employers 1 read tokens [0-9]+ in, [0-9]+ out plan used 5 hours 2% > 2%, 168 hours 7% > 7% ended every collected page was read' "$(said employers)"
check 'which is on record for the employer, not for a posting' 2 "$(sql 'select count(*) from inference_calls where dossier_id is not null and observation_id is null')"
seen=$(give research-compare <<<"$STANDARD"); digest=$(grep -oE '[0-9a-f]{64}' <<<"$seen" | head -1)
check 'a standard can be compared before it counts' '~nothing was changed' "$seen"
check 'it is not switched on by another digest' '~say --reviewed' "$(give research-on --reviewed "${digest/[0-9a-f]/x}" <<<"$STANDARD")"
check 'and is still off' '~standard off' "$(said research)"
check 'with the digest that was reviewed it is' '~^on\.' "$(give research-on --reviewed "$digest" <<<"$STANDARD")"
check 'as the state says' "~standard on since .*$digest" "$(said research)"
check 'and off again' '~^off\.' "$(said research-off)"
check 'the stack goes down as a whole' 0 "$(dc down >/dev/null; docker ps -aq --filter "label=com.docker.compose.project=$P" | wc -l)"
check 'nothing was asked of a job board, and no form was opened' '0' "$(dc up -d --no-build >/dev/null; posts)"
finished
