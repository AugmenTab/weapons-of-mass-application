# Activity ledger

The ledger is the Record-mode history of what you actually did: job applications and other
work-search actions, and, kept apart, commercial activity (proposals, engagements, deliveries,
payments, ideas). It is append-only. Every save is a revision you can see, and nothing is
rewritten silently. Reports (phase 02) read from it.

## What is stored where

| Table | Owns | Changes |
|---|---|---|
| `ledger_organizations` | Employers and clients. Roles are derived from activity, never stored. | Display fields only. |
| `ledger_opportunities` | A role, deliverable, consulting lead, managed service or idea. Type and variant fix its domain. | Label, title, location, description. Type and domain are fixed; reclassifying is a void and a new record. |
| `ledger_subjects` | The thing a chain of actions is about: a candidacy, proposal, engagement, delivery, acceptance, payment, … with an optional parent in the same opportunity. | Label only. |
| `ledger_activities` | One logical activity: its kind, domain and links. It also holds a projection of its current revision. | Projection columns only, recomputed from events. |
| `ledger_events` | Every revision (record, correct, void, restore) with the full facts, a reason and a ledger sequence number. | Never. No UPDATE or DELETE grant. |
| `ledger_blobs`, `ledger_evidence`, `ledger_evidence_links` | Stored files, the evidence records that name them, and deliberate links to activities. | Links are removed with a reason, never deleted. |
| `ledger_requests`, `ledger_import_batches` | Request idempotency and stored import results for safe replay. | Never. |

All tables use forced row-level security per tenant and are owned by one user. The app role
cannot rewrite history. A per-owner advisory lock serializes writes, and reports read under the
shared form of the same lock. `ledger_seq` orders every change, so a report can say exactly
which changes it includes.

The ledger owns its tables. The older `applications`/`jobs` tables are unchanged. The only
bridge is reapplication suppression: `ledger.listLedgerSubmittedJobKeys` adds submitted ledger
applications (dated or not) to the already-applied check. Drafts, failed or unconfirmed
attempts and commercial rows never suppress anything.

## Submitted, confirmed and evidenced are different things

- **Submitted** is your assertion: an `application` with result `submitted`. A self-recorded
  application counts as submitted without a receipt. The list shows a plain "No receipt" badge.
- **Confirmed** is the employer's acknowledgement. It is a separate `confirmation` activity on the
  same candidacy, never a second application, so confirming changes no submission date.
- **Evidenced** means a stored file is deliberately linked. A `confirmation`-purpose link needs a
  sentence saying what the file shows. Uploading a file or its type proves nothing by itself.
- A **failed** or **unconfirmed** `attempt` is not a submission.
- An incoming **rejection** (`outcome`) does not undo the application. Results are per event.
- **Unknown dates stay unknown.** They are never replaced with today's date, and undated
  activity is kept out of every dated total.

## API (`/api/ledger`, owner session, same-origin writes)

| Route | Purpose |
|---|---|
| `GET /activities` | History, filtered by domain, search, dates, kind, status, evidence and undated, with keyset paging. |
| `POST /activities` | Record (201), or replay the same idempotency key (200). A 409 `possible_duplicate` lists candidates to link to or to confirm as new. |
| `GET /activities/:id` | Detail: revisions, evidence (including removed links), opportunity, subject and the candidacy timeline. |
| `POST /activities/:id/corrections` | Correction with a reason and `expected_revision`. A stale revision returns 409 with the current values. |
| `POST /activities/:id/void`, `/restore` | Void or restore with a reason. |
| `POST /evidence` | Raw upload. The body is the file; `Content-Type` is its media type. Too large: 413. Mismatched type or active content: 415. |
| `POST /activities/:id/evidence`, `POST /evidence-links/:id/remove` | Deliberate link, and removal with a reason. |
| `GET /evidence/:id/download` | Always an attachment, with `nosniff`, a sandbox CSP and `private, no-store`. |
| `GET /organizations?q=` | Suggestions, with their employer and client roles. |
| `GET /import/template/:format`, `POST /import/preview`, `POST /import/commit` | CSV import, below. |

Validation errors return 400 (shape) or 422 (domain rules, with `issues[].field`).

## Importing history

Import from **History → Import**. A preview validates every row and writes nothing. You tick the
rows to import; a commit revalidates them under the ledger lock and imports them in one
transaction, once per confirmation (`batch_key`). Two layouts are recognized from their
header. Any other layout must be mapped column by column; nothing is guessed.

- `legacy-jobs`: `external_id, application_key, employer, role, url, kind, occurred, zone, mode,
  result, method, evidence, notes`. Rows with the same `application_key` are one candidacy.
  Employers are matched by normalized name within the file's namespace. `evidence` is a
  historical source claim, not an attachment. `notes` become private notes.
- `mixed-v2`: `external_id, opportunity_key, organization_key, organization, label, type, variant,
  kind, subject_key, parent_key, occurred, result, amount, currency, basis, private_note`.
  `parent_key` links, for example, a delivery to its engagement. Parents may appear anywhere in
  the file. Cycles, missing parents and parents on another opportunity are refused.

Source ids are scoped to the owner and a **namespace** (default: the layout name), so `A01` in
two sources are two records. Organizations are linked across sources only when you choose a
link in the preview (`organization_map`). Re-importing an unchanged row reports *already
imported*. A row that changed since it was imported is a *conflict*: correct the activity
instead.

One posting is one application unless you say otherwise. Which posting an application is for is
decided by one rule everywhere (import, manual entry and the already-applied filter of job
search): an ATS job id if the opening has one; otherwise the posting address of the
application's latest revision, so a correction moves it and an address cleared on purpose leaves
it with none; only an application that never named an address of its own uses the address its
opening was created with. Addresses are compared without tracking parameters such as
`utm_source`.

In an import, a new application's posting comes only from rows that will import: its
application and attempt rows first, its other rows only when those name no address. A refused
row never decides it. Rows of one application that name different postings are refused together
(`conflicting_posting`). A new candidacy whose posting already has an application recorded,
whether by hand, from another source or from an earlier import into the same namespace, is
marked *check first*. So is an application or attempt row for a candidacy already imported into this
namespace when it names a posting another candidacy holds: it may be the first row to say which
posting that candidacy is for. A candidacy never duplicates itself. So is a second candidacy for the same posting within one file, whatever the row
order. Follow-ups on the same candidacy (a confirmation, an interview) are never marked. A
*check first* row is not ticked and cannot be ticked until you confirm that it is a different
application; the commit carries that confirmation (`confirm_duplicates`) bound to the exact match
you reviewed. If a commit finds a possible duplicate the preview did not show (the same posting
was recorded in another tab meanwhile), it imports nothing and answers 409 `needs_review` with
the refreshed preview.

Example (the synthetic fixtures in `packages/db/test/fixtures/ledger`):

| File | Preview | After import | Re-import |
|---|---|---|---|
| `activities.csv` | 13 ready, K01 refused at line 15 (February 30) | 13 activities, 13 events | 13 already imported, 1 refused, no events |
| `mixed.csv` | 12 ready, X01 to X03 refused, in either row order | 1 employment and 11 commercial activities | 12 already imported, 3 refused |

### Backfilling an application you already sent (for example on Greenhouse)

1. Find the actual receipt, such as the "Thank you for applying" email or page. Save it as PDF,
   text or `.eml`.
2. **Record → Job application**. Enter the employer, the role and the posting address as you
   have it. Tracking parameters do not matter.
3. Use the date the receipt shows. If you cannot tell when you applied, choose **Date
   unknown**. Do not guess, and do not use the receipt time as the send time unless they are the
   same.
4. Result **Submitted**. Attach the receipt with kind **Receipt**, use **Shows this happened**,
   and say what it shows ("Greenhouse acknowledgement for this role").
5. If WoMA says it looks like something already recorded, add to the existing record rather than
   creating a second one.

The role is now suppressed from future discovery, dated or not, and appears in reports only
for the dates it actually has. Never import or seed someone else's real applications into an
installed instance.

## Checks

- `pnpm -F @wma/db test` covers schema, ownership, commands, evidence and import, against the
  fixtures.
- `pnpm -F @wma/api test` covers routes, refusals and download headers.
- `pnpm test:personal` covers the browser flows: timed quick entry with a receipt, every manual
  entry path and import. It also checks that the ledger and its files are byte-identical after a
  restart and after an encrypted backup is restored.
- `docker compose run --rm admin check-files` reports stored files that are missing or damaged. It deletes
  nothing.
