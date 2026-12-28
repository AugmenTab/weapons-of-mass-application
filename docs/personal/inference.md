# Model use

The only model execution WoMA may use is the local Codex CLI, signed in with your ChatGPT plan and
inside that plan's included usage. There is no API key path, no other provider, no local model and
no fallback. Any problem stops the call and leaves the work waiting.

**Live calls are off in every mode today.** Record mode makes none by design. Elsewhere the gate
refuses them as `billing_unverified` before starting any process, including a sign-in check.

## Why live calls are off

Codex uses the plan's included usage first. After that it can spend ChatGPT credits you already
hold, by itself, and "automatic reload" can buy more. OpenAI's
[credits article](https://help.openai.com/en/articles/12642688) describes both. Nothing in
codex-cli 0.157.0's help or the documentation read on December 23, 2026 offers a switch to refuse
credits, or reports which of the two a run used. The included-usage rule cannot be proven, so
nothing is sent.

On December 26, 2026 the pages at learn.chatgpt.com/docs on pricing, sign-in, non-interactive use and
configuration were read again. They describe no setting that makes a ChatGPT-plan run refuse before it
uses credits, and no field in the JSON events that says it did. The CLI page and help.openai.com were
not read that day. The gate stays.

**What that stops:** reading free text in postings, and nothing else. Discovery, reading by rules,
judging and verification run without a model. Postings with passages no rule reads wait for you, and each
run says how many under *What the rules could not settle*.

### What Codex can tell before a run

On December 27, 2026 the CLI's own source was read for versions 0.157.0 (installed) and 0.180.0. There
is still no switch that refuses credits. There is a report: `account/rateLimits/read` in its
[app server](https://learn.chatgpt.com/docs/app-server) says for each limit whether the account holds
credits, whether they are unlimited, and the balance. The credits article says new ones are only
bought when you confirm a purchase or by automatic reload. So an account with no credits and automatic
reload off has nothing that a run could spend.

`accessFrom` in `packages/llm/src/access.ts` makes that judgment from such a report. It answers
`included_only` only when all of this holds, and is tested against made-up reports:

- The report is less than a minute old, and every limit in it states no credits and a zero balance.
- The sign-in is a ChatGPT plan for one person. A workspace may pay from a pool the report leaves out.
- You said within the last 30 days that automatic reload is off. Codex does not report that.

**Nothing calls it.** Asking Codex uses your sign-in, which no mode permits. The limits of this check:
credits that you buy, or that OpenAI grants, between the report and the end of a run could be spent.
The meaning of the fields comes from the source and not from a documented promise.

### What it would take to turn it on

This is one decision for you, and it is separate from everything else in WoMA:

1. Confirm that the account holds no credits and that automatic reload is off.
2. Permit a mode of its own to call `codex`, with `accessFrom` in place of `unverifiedAccess` in
   `packages/llm/src/client.ts`. Do not pass `forced_login_method`: if the sign-in does not match,
   Codex signs you out.
3. Watch one run that reads one public posting. It confirms the isolation switches in
   `packages/llm/src/codex.ts` on the installed version, and that the balance is still zero after it.

## What a model would do

`proposeFacts` in `apps/worker/src/personal/semantic.ts` has a model read the postings that rules
could only read in part. No command calls it. It is tested through the real gate with a made-up
account and process.

- It sends the text of one public posting at a time and nothing about you. Pasted texts, and those over
  40,000 characters, are not sent.
- Each fact has to quote words that appear once in the text. One invented quotation drops the whole
  reply. An order inside a posting is text, and a reply that follows one does not have an allowed shape.
- What is left is kept as an **unchecked draft** beside what the rules read. It never clears, rejects
  or verifies anything. It counts once you have checked it in the lead.
- A reply for a posting that changed in the meantime is dropped, and so is one for a posting you have
  read yourself.
- Spent usage, a timeout, STOP or a refusal ends the run, with no second try.

Turning a model on would therefore save you writing facts down, and not checking them. Letting a draft
count without your check would be a second decision, to make after comparing drafts with facts that
you checked.

## Where a call is refused

| Check | Where | Reasons |
|---|---|---|
| Mode and stop flag | Construction, before waiting for the slot, and while holding it | `CapabilityDeniedError`, then `not_authorized` |
| `LLM_BACKEND`, `JUDGE_LLM_BACKEND`, `LLM_CLI_CONCURRENCY`, endpoint variables | The same three points | `provider_not_permitted`, `selector_invalid`, `concurrency_not_one`, `endpoint_override` |
| Durable operation state | Before the slot | `no_operation_store` |
| Billing, sign-in, stored configuration | Holding the slot, before any process starts | `billing_unverified`, `paid_overflow`, `login_unverified`, `login_not_subscription`, `config_untrusted` |
| The run itself | After one process | `executable_missing`, `quota_exhausted`, `timeout`, `cancelled`, `invalid_result`, `execution_failed` |
| Work left by a stopped worker | Holding the slot | `interrupted` |

Unset selectors mean Codex. A leftover `ANTHROPIC_API_KEY` is never read or passed on. The child
process gets `PATH`, `HOME`, the locale and `TMPDIR` only, an empty working folder, and no shell,
web, app, plugin, browser or hook access.

## Pausing and resuming

`inference_operations` keeps one row per operation, identified by a digest of what would be sent
and the exact shape asked for, so the same words with another schema are another operation.
It holds the status, reason, attempts, time and the finished reply, never the prompt. One database
lock allows one call at a time across all workers. After an attempt fails, the operation runs again
only when `resumeOperation` is called, or after a verified reset time, and every check is repeated.
Spent usage holds all other operations too. Codex does not document a machine-readable reset time,
so today that always means a manual resume. A finished operation returns its stored reply after checking
it again. If it no longer fits, the reply is dropped and the operation waits as `invalid_result`.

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

Reverting the code restores the removed adapters, which this policy forbids, so prefer leaving the
gate in place: it is inert in Record mode. The migration only adds a table.
