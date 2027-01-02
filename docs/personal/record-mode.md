# Record mode

Record mode is the only mode the personal app runs in. The separate commands for discovery and for applying each have their own, narrow mode. It is a positive allowlist: the instance can store and read its own records, authenticate its owner locally, report health, show a sanitized session and capability view, and keep local evidence and reports. Nothing else is available, and a ledger entry never grants permission to perform what it records.

## Configuration

| `WMA_MODE` | Result |
|---|---|
| `record` | Personal instance. Local capabilities only. |
| `discover` | Only for the `discovery` services, and only with `WMA_HOME`. Adds `external_read`, `lead_fetch` and `scheduler_dispatch` to the local capabilities; everything else stays denied. The API and the old worker refuse to start in it. |
| `apply` | Only for the `applications` services, and only with `WMA_HOME`. Adds `external_read`, `browser_action` and `job_board_write`; mail, accounts, models and accepting terms stay denied. The API and the old worker refuse to start in it. |
| `read` | Only for the `evaluation` and `codex` services, and only with `WMA_HOME`. Adds `model_call` and `cli_exec`; everything else stays denied, and neither can reach the web by itself ([inference.md](inference.md)). The API and the old worker refuse to start in it. |
| `legacy` | The original multi-tenant app, by deliberate opt-in only. It is refused when `WMA_HOME` is set, meaning a personal configuration is present. |
| missing, empty, misspelled, other | The API and worker exit non-zero before constructing anything. Every external guard denies. |

The stop flag is `WMA_STOP=1`, or a file at `WMA_STOP_FILE`, or `<WMA_HOME>/STOP`; with Compose, `admin stop` makes `run/STOP`. It wins over any mode: the worker starts nothing, and every external guard denies, even in legacy mode. A stop file created while a process runs takes effect at the next guarded call.

## Allowed and denied

| Allowed in Record | Denied in Record (typed `CapabilityDeniedError`, safe message) |
|---|---|
| `local_records`, `local_auth`, `health`, `session_info`, `local_evidence`, `local_reports`, `local_profile`, `local_evaluation`, `local_verification` | `external_read`, `lead_fetch`, `model_call`, `cli_exec`, `job_board_write`, `account_change`, `outbound_email`, `mailbox_poll`, `calendar_write`, `browser_action`, `client_outreach`, `proposal_submit`, `terms_accept`, `contract_execute`, `payment_action`, `demo_entry`, `workflow_dispatch`, `scheduler_dispatch` |

The denials are enforced at three layers:

1. **Startup.** The API loads only the personal app. It skips `.env`, needs no vault key, session secret or Google configuration, and binds to 127.0.0.1. In its container it listens inside, and Docker publishes that port on 127.0.0.1 only. The worker exits before constructing pg-boss, the model client, job handlers, schedules, the pending-job dispatcher or demo forms.
2. **Routes.** Legacy route families are absent and return 404, exactly like an unknown path. Each probe is audited in `capability_denials` with category, surface and time only. Mutations require one of the instance's own origins, every request must use a loopback host name, and writes pause while a backup holds the maintenance flag.
3. **Constructors.** Every external client and dispatcher calls `assertExternalCapability` before it exists. See [capability-inventory.md](capability-inventory.md).

The web shell reads the capability view from the server and displays it. No client flag can enable anything.

Queued legacy work, such as `pending_jobs` rows and pg-boss tables, is left untouched and never replayed. Model usage accounting interfaces are kept for later phases. In Record mode the model client cannot be constructed, so model calls, retries and paid fallbacks are all zero by construction.
