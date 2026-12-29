# Model use

The only model execution WoMA may use is the local Codex CLI, signed in with your ChatGPT plan and
inside that plan's included usage. There is no API key path, no other provider, no local model and
no fallback. Any problem stops the call and leaves the work waiting.

**Only two commands may run it:** `docker compose run --rm evaluation run` and `evaluation employers`, in a mode of their own
(`WMA_MODE=read`), and only while a permission holds that you gave. Record mode, discovery, sending
and the old worker still refuse every call before starting any process, including a sign-in check.

## What it is for

Discovery and the fixed rules read what they can. Most postings also hold sentences that no rule
reads, and those keep a posting open. Codex reads the open ones, the most promising first, and each is
judged again at once with what it found.

- **Codex says what the words state.** It gets the text of one public posting in numbered passages, with
  addresses of people, phone numbers and links taken out. It never gets your profile, your rules, your
  history or another lead. Pasted texts are not sent, nor are texts over 40,000 characters.
- **WoMA decides what follows from it**, on this machine, by the rules you approved
  ([evaluation.md](evaluation.md#what-codex-reads)). Codex has no say in preferences, verification, approvals or sending.
- A posting that the rules already rejected is not sent. Neither is one you have read yourself.

Codex can also describe an employer from public pages, by a command of its own. It gets those pages and neutral
questions, and not why anybody asks ([employer-research.md](employer-research.md)).

A posting costs up to two calls. The first lists the facts of each passage with their exact words. The
second is asked about each of them as if somebody else had made it, and also about every passage that was
set aside although it has a word that often carries a condition. What it does not confirm stays unread.

## Before the first run

1. **Look at your ChatGPT account.** The credit balance has to be zero and automatic reload off.
2. **Sign in**, once. The page and the code are shown to you, and the sign-in stays in a volume of its own:
   ```bash
   docker compose run --rm codex login
   ```
3. **Say so.** The two flags are your word for step 1. It holds for 30 days, whatever happens to
   permissions, and is void when credits are seen or another account is signed in:
   ```bash
   docker compose run --rm evaluation confirm --no-credits --reload-off
   ```
4. **Permit a number of calls.** `--model` is the name that Codex
   uses for a model:
   ```bash
   docker compose run --rm evaluation allow --calls 40 --per-day 40 --days 3 --model NAME
   ```
5. **Read one posting and look at the result:**
   ```bash
   docker compose run --rm evaluation run --most 1
   docker compose run --rm evaluation proof
   ```

## Commands

| Command | |
|---|---|
| `evaluation status` | Where things stand, what waits, and what to do next. Asks nobody |
| `evaluation proof` | The last decision that rests on what Codex read, with this very image. Ends with 1 if there is none |
| `evaluation confirm --no-credits --reload-off` | Your word on the account, kept for 30 days |
| `evaluation run [--most N] [--minutes N] [--calls N] [--lead ID]` | Reads open postings: 5 of them and for 30 minutes unless you say otherwise. `--calls` limits this one run, beside what the permission and the last 24 hours leave. `--lead` reads that posting alone, also one you applied for, which stays marked as such. At the end it shows the tokens and how much of your plan was used before and after, as far as Codex tells |
| `evaluation employers [--most N] [--minutes N] [--calls N]` | Reads collected pages about employers, one employer unless you say otherwise. See [employer-research.md](employer-research.md) |
| `evaluation resume` | Tries once more what failed or ran out of usage |
| `evaluation disable` | Ends the permission. `admin stop` also ends a call that is under way |
| `codex login`, `codex logout` | Sign in, and forget the sign-in |

| State | Means |
|---|---|
| `offline` | There is no permission. Postings with unread passages wait |
| `ready` | Permitted, and nothing was read yet |
| `active` | It has read postings |
| `paused` | The permitted calls or the usage of your plan are spent |
| `blocked` | STOP is set, or credits were seen |

A run that sends nothing says why. Work that was not reached stays in the queue, which is simply every
open posting with a passage nobody has read.

## What a permission covers

As many calls and days as you say, up to a million and a year, and a number per 24 hours that also counts
calls of earlier permissions. Every call is written down before it is made, so one that broke off counts.
A call is one start of the Codex CLI. `evaluation run` repeats none by itself. The unattended search tries again what timed out or broke off, a few times, and what a used-up plan stopped once the plan has room ([search.md](search.md)). Inside one start the CLI may send a request
again when the connection breaks, and for the ChatGPT sign-in that cannot be switched off.
There is one permission at a time, and it cannot be changed, only ended. It ends for good when you say so, when it
runs out, when a backup is restored, and **when any credit is seen on the account**.

## The risk that is left

Codex uses the plan's included usage first. After that it can spend ChatGPT credits you already hold, by
itself. There is no switch to refuse that for a personal plan; read on December 27, 2026 in the
[credits article](https://help.openai.com/en/articles/12642688) and in the source of codex-cli 0.157.0
and a 0.181 preview.

So WoMA asks before each call, and once after it, what the account holds (`account/rateLimits/read` of the
[app server](https://learn.chatgpt.com/docs/app-server)). It goes on only when all of this is so:

- The answer is less than a minute old, and every limit in it states no credits and a zero balance.
- The sign-in is a ChatGPT plan for one person. A workspace may pay from a pool the answer leaves out.
- You said within the last 30 days, and about this account, that automatic reload is off. Codex does not
  report that. Ending or replacing a permission does not touch it, and a new permission makes it no newer.

New credits are only bought when you confirm a purchase or by automatic reload. What this cannot rule out:
promotional credits that OpenAI adds between the question and the end of a call could be spent. The owner
accepted that on December 27, 2026. The meaning of the fields comes from the source and not from a promise.

## The walls around the CLI

| Service | Has | Can reach |
|---|---|---|
| `evaluation` | your database, through its limited role | the database and `codex`. No way out |
| `codex` | the sign-in, and nothing else of yours | `codex-gate` |
| `codex-gate` | nothing | `chatgpt.com` and `auth.openai.com`, port 443 |

`codex` answers two questions, "what does the account hold" and "run this one text", one at a time. It cannot
be made to run another command, and `api.openai.com`, where usage is sold by the token, is not reachable.
The app, discovery and sending cannot reach it. The sign-in is in no backup: sign in again after a restore.
The CLI is fixed by version and digest in `deploy/personal/Dockerfile`.

## Where a call is refused

| Check | Where | Reasons |
|---|---|---|
| Mode and stop flag | Construction, before waiting for the slot, and while holding it | `CapabilityDeniedError`, then `not_authorized` |
| `LLM_BACKEND`, `JUDGE_LLM_BACKEND`, `LLM_CLI_CONCURRENCY`, endpoint variables | The same three points | `provider_not_permitted`, `selector_invalid`, `concurrency_not_one`, `endpoint_override` |
| Durable operation state | Before the slot | `no_operation_store` |
| Your permission, and what is left of it | Holding the slot, last of all | `limit_reached`, `not_authorized` |
| Billing, sign-in, stored configuration | Holding the slot, before any process starts | `billing_unverified`, `paid_overflow`, `login_unverified`, `login_not_subscription`, `config_untrusted` |
| The run itself | After one process | `executable_missing`, `quota_exhausted`, `timeout`, `cancelled`, `invalid_result`, `execution_failed` |
| Work left by a stopped worker | Holding the slot | `interrupted` |

Unset selectors mean Codex. A leftover `ANTHROPIC_API_KEY` is never read or passed on. The child
process gets `PATH`, `HOME`, the locale, `TMPDIR`, the folder of its sign-in and its way out only, an empty working folder, and no shell,
web, app, plugin, browser or hook access.

## Pausing and resuming

`inference_operations` keeps one row per operation, identified by a digest of what would be sent
and the exact shape asked for, so the same words with another schema are another operation.
It holds the status, reason, attempts, time and the finished reply, never the prompt. One database
lock allows one call at a time across all workers. After an attempt fails, the operation runs again
only after `evaluation resume`, or after a verified reset time, and every check is repeated.
Spent usage holds all other operations too. Codex does not document a machine-readable reset time,
so today that always means a manual resume. A finished operation returns its stored reply after checking
it again. If it no longer fits, the reply is dropped and the operation waits as `invalid_result`.

## What was wrong with a reply

The format that Codex is given and the format that is accepted come from one definition. Which fields there
are, the kinds of value, the size of every list and the range of every number are sent as rules. The length and
pattern of a text are sent as words in the description, since the strict format does not take them for every
model, so a reply can still break those.

A reply with a fault loses the faulty part and nothing else ([evaluation.md](evaluation.md#what-codex-reads)).
Only what is left is stored. `inference_calls.issues` keeps why, and `evaluation run` prints it: the
stage (`reply`, `shape`, `fact`, `evidence`, `group` or `answer`), a code, the name of the field, the limit that
was broken, and how often. No word of the reply or the posting is in it, and a field name that Codex made up is
shown as `x`. `invalid_result` is left for a reply with nothing in it that can be used.

Usage the CLI does not report is stored as null, not zero. None of this is counted as an
application, an activity or revenue.

## Inference paths found

| Path | Now |
|---|---|
| Worker start, submission, inbox, daily run, judge override, prep plan, negotiation | `createLlmClient`; calls carry state through `meterLlm` |
| Anthropic API client, `claude` and `grok` adapters | Removed, with the SDK dependency |
| `apps/worker/src/evals/bridge.ts`, `scripts/gauntlet.sh` | Recorded replies only, or refused |
| `tests/evals` model judge and `generate.py`, which called a paid API directly | Removed |
| `RUN_LLM_SMOKE` tests and the network-guard exception | Removed |
| `scripts/deploy.sh` copying an API key to a server | Removed |

## Rollback

`evaluation disable` turns it off and leaves everything that was read. Going back to an earlier version needs
a backup from before the upgrade ([operating.md](operating.md#upgrade-and-going-back)): readings count from
`evaluation/9` on, skills go by their other names from `evaluation/10` on, and the readings of
`posting-model/5` and `evaluation/11` came last. Earlier versions do not know them.
