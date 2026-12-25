# Early vacancy screen

`screenVacancy` decides, from evidence somebody already has, whether a vacancy is worth any further
work. It is a pure function in `@wma/shared/screening` (`packages/shared/src/screening`). It has no
clock, network, model, database or account access. The app calls it as the first step of judging a
lead you supplied ([evaluation.md](evaluation.md)).

It is separate from the legacy model judgment (`Judgment` in `packages/shared/src/jobs.ts`), and it
never records an activity. A captured vacancy or a decision is not an application, not a
work-search action and not submission evidence.

## Replay

```bash
pnpm screening:replay
```

Runs the 44 synthetic scenarios and the negative tests offline, and prints one line per scenario:
the status, the deciding reasons, what else is open and the next step. The test setup refuses any
connection that leaves the machine. Scenarios are in `packages/shared/test/fixtures/screening/`, as
labels that `test/screening/expand.ts` turns into cited listing text.

## Statuses

| Status | Meaning | `next_step` |
|---|---|---|
| `reject` | An exclusion is proven. | `stop_source` (this listing only) or `stop_role` (the opening) |
| `review` | Something needed is missing, unclear or contradictory. Internal; never a shortlist. | `recover_source`, `resolve_internally` or `classify_engagement` |
| `continue` | Eligible for `later_checks`, which come before any shortlist. | `run_later_checks` |
| `out_of_scope` | Scoped commercial work, which has its own path. | `commercial_evaluator` |

Reject wins over review, and review over continue. `reasons` holds everything that decided the
status, in a fixed order; `unresolved` holds open facts that did not. There is no score, approval
or "apply".

| Reason | Scope | Raised when |
|---|---|---|
| `undisclosed` | source | The text withholds the employer or end client, or a complete third-party listing names none. |
| `unrelated` | role | Unrelated operational labor is required, even once, paid or not. |
| `remote` | role | Office attendance or a hybrid or onsite schedule is required, or the home state is excluded. |
| `engagement` | role | It is unclear whether this is employment. |
| `identity` | source | Party statements conflict, or who hires is not settled. |
| `incomplete` | source | The listing text was never fully seen. |
| `unavailable` | source | The latest retrieval failed after an earlier capture. |
| `closed` | source | The source says the vacancy is closed. |
| `conflicting_update` | role | A later or linked listing contradicts or drops a proven role exclusion. |
| `conflict` | source | The caller marked the capture conflicting and no more specific reason applies. |
| `obligation` | role | It is unclear whether labor or attendance is required. |
| `duty_unclear` | role | A required duty could not be classified. |
| `attendance` | role | Required presence other than office attendance, such as a site visit. |
| `remote_unconfirmed` | role | The listing does not confirm remote work from the home state. |
| `seniority` | source | The advertised title and the role's own title state different levels. |

## Input

The caller supplies structured facts and the exact text behind them. The contract is in
`contract.ts`; anything missing, unknown or uncited is refused with `ok: false` and a list of
`{path, code}` issues, before any rule runs. Issues never repeat input values.

- **Policy.** `ruleset`, `revision`, a switch for each exclusion, and the remote rule with its home
  state. All explicit: there is no default, and no policy means no decision. Policies are supplied
  per call and are never stored in this repository.
- **Opportunity.** The ledger's type and variant, plus how the work is engaged. A staff placement is
  screened as employment even when it is labeled a contract. A type and engagement that disagree go
  to review.
- **Sources.** Each has an id, a URL or opaque key, a role and an ordered history of captures,
  failed retrievals and closures.
- **Evidence.** Every stated fact cites a span of its own snapshot. A named party must appear in the
  cited words. A complete listing must account for the employer, duties and location: either a
  fact, or an `absences` entry with the range that was read, which must cover every section.

### Text, offsets and digests

`start` (inclusive) and `end` (exclusive) count UTF-16 code units of `text` exactly as supplied, as
in JavaScript's `text.slice(start, end)`. Nothing is trimmed or normalized. A span may not be empty,
blank or split a surrogate pair. `sha256` is the lowercase hex SHA-256 of `text` as UTF-8.

Results cite positions and ids only, never listing text, names or addresses, so they are safe to
log. Listing text is never interpreted: instructions inside it have no effect.

## Rules worth knowing

- **Disclosure.** Logos, guesses, matching pay, URL patterns and generic descriptions are kept as
  hints and never identify anyone. Nor does the publisher's own name or a payroll agency. A
  recruiter hiring for its own team is direct. Naming a party passes disclosure only:
  `representation` stays in `later_checks`.
- **Silence.** Only a complete listing can prove an omission. An excerpt that explicitly withholds
  the employer is enough to reject.
- **Summaries.** A paraphrase is not listing text. It can neither clear nor reject.
- **Location.** Judged from the listing's own words. A badge neither confirms remote work nor
  softens an exclusion. Other states in the policy only produce a `portability` warning.
- **History.** `sequence` decides order and must agree with `observed_at`; ties are refused.
  `observed_at` takes at most three decimals of a second; anything finer is refused, not rounded.
  Repeated delivery of an identical observation is ignored, and reusing its id for anything else is
  refused. `last_complete` and `latest_retrieval` are separate: a missing page keeps the evidence,
  keeps a rejection, and never means the vacancy closed. `history` shows what each capture
  established when it was observed, using a linked original only as captured by then, so later
  evidence never rewrites it. The decision itself uses the newest evidence.
- **Revisions.** A complete revision becomes the current description, so a new disclosure clears an
  old `undisclosed`. One that drops a proven duty or office exclusion, or names somebody else, goes
  to review instead. A change of pay or tools changes nothing.
- **Several sources.** Each gets its own decision. Two sources count as the same opening only when
  one contains, or once contained, the exact address of the other (`linked_original`). Then role
  exclusions, closures and conflicting updates follow the link. A disclosure failure does not, so
  an employer's own listing is never rejected because an intermediary hid its name.
  - Losing the address in a revision does not undo the link. If the revision also names somebody
    else, stops naming them or links elsewhere, exclusions become `conflicting_update` instead.
  - Only wording about the same kind of duty can dispute a duty exclusion. A listing that confirms
    remote work from the home state disputes a `remote` one.
  - Linked listings that name different employers, or different end clients, both go to review.
    That lasts until a complete listing names one party, alone, that the other side also names.
    A partial capture, a summary, silence, a lost address or a listing naming both settles nothing.

## Limits

- The caller classifies duties, seniority and locations. The screen checks that the cited words
  exist, and that a party's name is in them, but not that the classification is right.
- Locations are US states. Only one home state is supported.
- A dropped role exclusion stays in review for as long as the old capture is in the history. No
  override exists yet.

## Rollback

Revert the code. The screen itself has no migration, stored data or setting to undo.
