# Weapons of Mass Application

An agent that runs a job search end to end: builds a profile from your connected accounts, finds postings, decides which are worth applying to, writes a tailored resume for each, submits the application, handles recruiter email, and books interviews only after you confirm a time.

Hackathon MVP of a multi-tenant SaaS.

## Personal instance (Record mode)

```bash
cd deploy/personal
docker compose up -d --build            # http://127.0.0.1:4317, on this machine only
docker compose run --rm admin secret    # what to sign in with
```

A local, single-owner record of employment and commercial activity that needs no provider login and performs no external actions by itself. Docker with Compose is all the host needs. Start with [docs/personal/operating.md](docs/personal/operating.md).

## Documents

| File | What it is |
|---|---|
| [docs/PRD.md](docs/PRD.md) | Product requirements: decisions, assumptions, requirements per module, data model, demo plan, acceptance criteria. The behavioral source of truth. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System diagram, daily-run and scheduling sequences, boundaries. |
| [docs/llm-cost.md](docs/llm-cost.md) | LLM cost ledger: what each model call records, the purposes, how jobs are wired, how to read it. |
| [openspec/](openspec/) | [OpenSpec](https://openspec.dev) specs and changes. Each change has a proposal, delta specs in SHALL / WHEN / THEN form, a design and a task list. |

## Model use

The only model execution allowed is the local Codex CLI, signed in with your own ChatGPT plan and
inside its included usage. There is no API key path, other provider or fallback. Live calls are
currently off in every mode, because Codex offers no way to refuse paid credits once the plan's
usage is spent. See [docs/personal/inference.md](docs/personal/inference.md).

## OpenSpec

Install the CLI once:

```bash
npm install -g @fission-ai/openspec@latest
```

Then, from the repo root:

```bash
openspec list
```

```bash
openspec validate --all --strict
```

Changes are meant to be applied in this order, since each builds on the capabilities of the one before:

1. `mvp-foundation`: tenancy, Google sign-in, profile, survey, review gate, activity log, credential vault
2. `job-discovery-and-decision`: company and job discovery, apply decision, stateless daily run
3. `application-submission`: resume tailoring, form answers, ATS submission, ATS accounts, CAPTCHA chain
4. `inbox-and-scheduling`: Gmail sync, follow-ups, interview scheduling, notifications
5. `dashboard-and-demo`: kanban, panic search, run view, feedback, prep plan, negotiation support, simulated recruiter

In Claude Code, `/opsx:apply` works through a change's tasks and `/opsx:archive` merges its deltas into `openspec/specs/`.
