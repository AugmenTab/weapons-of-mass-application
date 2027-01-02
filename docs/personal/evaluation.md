# Judging leads

Leads are openings you supply yourself or that [discovery.md](discovery.md) found. WoMA keeps the text, helps you record what it says, and compares that with your approved profile. It happens on this machine. The app never opens the address, calls a model, contacts anyone or adds an activity to your history.

## Use it

1. **Leads → Add a lead.** Choose the kind of work and paste the full text. You can save an address alone, but it cannot be judged. Sign-in details and tokens are removed from the address.
2. **Record what it says.** WoMA does not read a pasted posting for you. A posting that discovery took from a job board's interface is read by fixed rules first; see *Postings read by rules* below.
   - Select words with the mouse, or with Shift and the arrow keys, choose *Record a fact* and say what they state. One passage can hold several facts. *Undo* takes back one step at a time.
   - *Work line by line* offers the same without selecting anything.
   - *Import a draft* takes facts you already have in the format below. Each claim is shown beside its words, compared with what you recorded, and added only if you choose it. If a draft would join or separate requirements you already recorded, it shows how they belong together now and afterwards, and is not ticked for you. After any edit the draft has to be checked again.
   - Join requirements when any one of them is enough, and say how firmly that is asked. *Preferred* never counts against a job.
   - A fact accounts for its own words and nothing else. *Go through what is left* lists the passages nobody has read, so you can set them aside together.
   - Tick that you checked the facts, then *Save and evaluate*. Facts you have not checked never clear or reject a lead, and the last ones you did check still count.
3. **Evaluate.** The result is one of:
   - **Reject**: a proven reason, with the words it rests on.
   - **Review: look something up**: evidence is missing, unclear or contradictory.
   - **Review: your choice**: the facts are clear, and only you can decide.
   - **Eligible, pending verification**: nothing speaks against it so far. This is not permission to contact anyone.
4. **Decide for yourself**, if you like. You can waive a preference or an open choice, with a reason and an end date, or skip the lead. Each requirement, figure or duty is its own point, so waiving one license leaves another open. Missing evidence, unmet requirements and the early screen cannot be waived. The original result stays as it was. Your decision also counts for later evaluations until its end date, or until the text, the recorded facts, the kind of work or your approved profile changes.

## What the rules do

- The early screen ([screening.md](screening.md)) always runs first. If only your location or only your exclusions are approved, that part still rejects, the other part is listed as not run, and nothing is cleared. If it rejects a listing, later checks are listed as not run.
- Requirements joined by "or" need one of them; the others need all. Preferred items never count against you.
- An ordinary degree never blocks, and is never claimed for you. A graduate degree without a met alternative is your choice. A missing license rejects. A degree in another subject, or a certificate where a license of the same name is asked for, is your choice and is never reported as held.
- Time is compared with proven and possible months, so unclear dates lead to a question and not to a rejection. "Typically five years" is not a minimum.
- An AI product, an offered assistant, agents that implement, and permission to delegate are four different facts. Only the last two together clear a technology you would not write by hand, and not when the listing is vague or contradicts itself about who repairs it.
- Your veto on writing or learning a technology by hand holds regardless of pay.
- Limits you did not set are shown and never enforced.

### Where, by hand, and gaps

These count only once you approve them under **Profile → Preferences**. Each can be left out.

| Preference | What it does |
|---|---|
| Remote, hybrid and offices | Ranks the ways of working you accept, best first, and the cities an office may be in. Any other way or city is rejected. Remote work has to be open to your state. A city stands for itself: not for its state, its region or another city of that name |
| Writing code by hand | Names what you will write by hand, and what you want to be asked about. Being willing is never shown as being able |
| Jobs that forbid AI tools | Rejects, asks or accepts, except for work in the languages you name. Rules about AI in the application or interview are something else |
| Gaps in experience | Says whether fewer years or a missing skill rejects, asks or is acceptable. An accepted gap stays visible and is never called met. Licenses, clearances and graduate degrees are not gaps, and neither are years that a job firmly demands and you clearly do not have: see below |
| Clearance and service | Compared with what a job demands. It never answers a question on a form |
| Field of work | Changes the order of leads, never the outcome |

- **Years.** A job is rejected when it demands at least a year more than your dates allow, whatever you said about gaps. The finding also cites what else that line demands and your profile does not show. It stays open if another way in is offered, or if agents do the work and you may let them. Preferred, typical or unclear wording never rejects. Neither does a skill your profile does not mention: that you did not write it down proves nothing.
- **Names of skills.** Your entry for a skill also counts under its other names: *backend engineering* is *backend development*, *Postgres* is *PostgreSQL*, *Golang* is *Go*, for vetoes too. The names are listed one by one in `packages/shared/src/owner-profile/competency.ts`; similar words are never enough. An entry can also show that you did something broader, such as PostgreSQL for *relational databases*. That never shows for how long, nor that you can do it without help.
- A board's own "remote" label decides nothing. If the text does not say where and how the work is done, does not name the office, or says two things that are not a choice, the lead is to be looked into. A rule about where one may live counts wherever it stands: a job that takes your state in one sentence and leaves it out in another is never accepted.
- Several ways of working to choose from, or several offices, need one that you accept. The best one counts.
- The list of leads puts the best place first, then the better fit.
- Pay changes the pay finding and nothing else. A figure for your home state is used before one for everywhere, and one for another state never counts. You say where each figure applies: everywhere, only in some states, everywhere but some states, or unclear. If it is not clear which applies, pay is left to verify.
- One checked fact that rules the job out rejects it, even if the rest is unread. Clearing a job takes a complete text with every passage read or set aside.
- Only listing text decides. A summary never clears, rejects or replaces a listing; what it says is shown so you can look into it.
- What you checked stands. If you checked a reason to reject in one text, a later text lifts it only when that text is complete, fully read, checked and not cut off. Drafts, partial copies and failed looks never do. The early screen goes by the same rule. Correcting the facts of the text it stands in lifts it too: *Open its facts* beside the reason opens that text, and *Text to read* moves between the texts of a source. Unsaved work on each stays until you leave the page. It does hold back a lead that was clear.
- Several listings of one job are judged one by one. A reason found on one never clears or silently rejects another. Waiving a point does not clear a lead while another listing proves a reason to reject the job. Only a waived technology point also counts on the other listings.

## Postings read by rules

After a discovery run, `posting-forms/3` (`packages/shared/src/evaluation/forms.ts`) reads lines that say one thing in a fixed form, such as `Company: Example`, `Fully remote. Open to residents of any state.`, `No on-call` or `At least 3 years of Haskell`. A line counts only as a whole. A word inside another sentence proves nothing, and nothing is read under a heading the rules do not know. A title is read in its parts: words that name a role, and conditions in the same fixed forms, such as `(On-site only)`. Any other word in it stays unread. What the rules do not read stays unread, and an unread passage keeps the lead in review.

It also reads (`statements.ts`):

- **Whole sentences** about required on-call duty, expected hours, clearance, relocation help, one single range of pay, coming to an office ("We work from our offices on Mondays"), remote work and who may do it, and engineers who are told to have coding agents write the code. A sentence with a negation, a wish, a past job or a condition in it is left unread or marked as unclear, and so is one under a heading such as *What you will not do*.
- **Fields of the board**: location, other locations, workplace type and pay. An office with a named city, or remote work for another country, counts against a job. A way of working is read however the board writes it, such as `On Site` or `in_office`. With a word the rules do not know, the fields settle nothing.
- **Remote work the text may offer is always kept.** With "Work from home anywhere in the United States" under an office in another city, both statements stay and the lead is to be looked into. A sentence about other teams, some days at home or a stipend is no such offer.
- If the text says people come in and does not say where, and the board names a place, the two are read together.
- **A field never clears a job.** If only a field says that a job is remote in your country or in one of your cities, the lead is ranked by it and the point stays to be looked up. The board's flag *Remote: yes* says nothing: boards set it for hybrid jobs too.
- A city without its state is taken only when it can mean one place. Anything else leaves the place open.

Measured on December 27, 2026, under one full set of preferences. No posting was read in full, the median was 2.4% of the text, and **none was cleared**. Rejected, out of the postings read:

| Postings | Sentences not read | First version of these rules | Now |
|---|---|---|---|
| 568 from 53 boards | 0 | 248 | 279 |
| The same 568, read again with the workplace field of the board | 0 | 405 | 418 |
| 34 more that could not be fetched before | 0 | 12 | 15 |

So most of the difference between the first two rows comes from what is fetched and not from the rules. With the same rules and texts, but without preferences for ways of working and cities, 74 of the 568 are rejected.

Facts have three kinds of standing, and the screen says which:

| Standing | Counts |
|---|---|
| Checked by you | Yes, and before the others |
| Read by rules | Only while the same rules give exactly the same facts again for the saved text |
| Draft, whoever wrote it | No |

What rules read is never marked as checked by you. It cannot lift a reason you checked, and saving your own facts replaces it. Most real postings contain sentences no rule reads, so expect most of them to wait for you. On 27 December 2026 all of them did: of 568 real postings from 53 boards none was read in full. The rules read 2.5% of the text of the middle one, and 10% of the best. They can rule a posting out, but do not count on them to clear one.

## What Codex reads

If you permit it, Codex reads the open postings that hold passages no rule reads ([inference.md](inference.md)). What it says is a claim until it passes these checks (`packages/shared/src/evaluation/semantic.ts`), and the same checks run again every time it is used:

- It never writes out what it cites. Each word of a passage has a number, a fact gives the first and the last, and WoMA takes the words from the saved text. The same goes for names: a skill, a tool or an employer is given as the numbers of its words. A name written out is refused, also when it is only another form of a word that is there.
- The words speak of what the fact claims: its numbers and names, its subject, and no refusal taken for a demand. "Not required" is not *required*, and "agents" in a product is no permission to use one.
- A second call, which does not know it is checking a model, agrees. It sees the heading above the words, and gets "A or B" as one claim.
- The words beside a demand do not take it back. From "no Rust needed" nobody can cite "Rust" alone.
- "Knowledge of X or excitement to learn it" is one demand that either meets. Who works in X gladly meets it without experience, and for a technology you will not learn only knowing it already does.
- Whether a line is required is read off the line and then off its heading. Under "The ideal candidate" or "You might be a good fit if you", a line with no "a plus" or "preferred" of its own is asked about as required, whatever the first call said.
- "A, B, or another C" is one choice, also when the reply lists its parts one by one. A choice that lacks a part, or whose line lost anything, is dropped with all its parts: without the missing one it would ask for more than the posting does.
- In "7 years of software engineering experience building X" the years count for software engineering, and X is asked about as a skill beside it.
- A way of working that is called one of several has another one beside it. Otherwise it would hide that the job is tied to an office, so it is refused.
- One bad claim about a passage, and the rest of that passage stays unread, also where another fact quotes the same words.
- A part of the reply that does not keep to the agreed format is dropped, and its passage stays unread. The rest of the reply still counts. Alternatives ("A or B") that are malformed go together with every fact they named: read one by one, each would look like a demand of its own. If a broken group does not say what it joined, no fact it could have meant is kept.
- A passage left out of the reply, or spoken of twice, is not read.

What passes counts beside what the rules read. It can reject a job, with the sentence it rests on, and it can clear one, but only when **no** passage is left unread. That no line warns of something never clears a job. Where Codex and the rules say different things, both stand, and the lead says that the text contradicts itself. That does not go for a line in which the rules found the way of working but no office: where Codex read the same way of working there and named the office, its reading stands for the line. An office in a city known to be abroad rules a job out also when no way of working is named, unless the posting speaks of remote work or of people in the United States. When one line says "hybrid" and another names the office, they are read as one statement, and a finding about it cites both.

A skill is compared under its bare name: "core X", "X fundamentals" and "X such as Y" are X, and "server-side development" is backend development. The names are written down one by one in `competency.ts`. "Large-scale X" or "operating X" asks for more than an entry named X shows, so it stays open and says which entry shows a part of it. A newer text of the posting puts an end to what was read in the older one. Facts you save yourself replace all of it.

## What is kept

Text, readings, evaluations and decisions are only ever added. An evaluation refers to the exact text, reading and approved profile versions it used, and *Compute again* checks that it still gives the same result. Evaluations made by older rules (`evaluation/1` to `evaluation/10`) stay readable and still compute to the same result with those rules. New ones use `evaluation/11`. Readings made by the removed text rules (`plain-rules/1`) stay as they were saved.

All of it is in the database, so your encrypted backup includes it.

## Pilot calculator

**Leads → Pilot calculator** projects what a small paid service would leave per period and per hour, before taxes. An empty box means unknown, and the result then says so. Nothing is saved.

## Draft format

A draft is JSON with the facts and, if any, the requirements where one of several is enough:

```json
{
  "facts": [
    { "quote": "Master's degree", "fact": { "kind": "requirement", "strength": "required", "needs": { "test": "education", "level": "master", "field": null } } },
    { "quote": "or five years with Python.", "fact": { "kind": "requirement", "strength": "required", "needs": { "test": "experience", "competency": "Python", "months": 60, "wording": "at_least" } } }
  ],
  "alternatives": [{ "strength": "required", "facts": [0, 1] }]
}
```

- `quote` is copied exactly and appears once in the text. Take more words around it if it repeats.
- `alternatives` names facts by position, counting from 0.
- `observation_id`, `sha256` and `revision` may be added. They then have to match the text you import into.
- Nothing else is accepted: no ids, offsets, check marks, completeness or decisions. If one part is wrong, nothing is imported.

Every kind of fact (`?` marks a field that may be left out):

```text
{ kind: "title", where: "advertised" | "role", seniority: "intern" | "junior" | "mid" | "senior" | "lead" | "staff" | "principal" | "manager" | "director" | "executive" | "unstated" }
{ kind: "party", role: "employer" | "end_client" | "payroll_agency" | "publisher", name: text }
{ kind: "party_withheld", role: "employer" | "end_client" }
{ kind: "hiring_for", value: "own_team" | "client" | "unclear" }
{ kind: "original_link" }
{ kind: "duty", duty: "role_work" | "technical_support" | "customer_conversation" | "volunteering" | "field_observation" | "site_visit" | "office_attendance" | "restaurant_service" | "retail_service" | "warehouse_work" | "other_operational_labor" | "unclassified", obligation: "required" | "optional" | "unclear", attendance: "in_person" | "remote" | "unclear" | "not_stated", cadence: "once" | "recurring" | "unclear" | "not_stated", location: text | null }
{ kind: "presence", what: "offsite" | "onboarding" | "relocation", obligation: "required" | "optional" | "unclear", cadence: "once" | "recurring" | "unclear" | "not_stated" }
{ kind: "location_badge", mode: "remote" | "hybrid" | "onsite" | "unspecified" }
{ kind: "location", mode: "remote" | "hybrid" | "onsite" | "unspecified", residence: { rule: "anywhere_us" } | { rule: "only", states: [state code, ...] } | { rule: "except", states: [state code, ...] } | { rule: "including", states: [state code, ...] } | { rule: "outside_us" } | { rule: "unspecified" }, offices?: [{ city: text, state: state code | null }, ...], option?: true, board?: true }
{ kind: "relocation_help" }
{ kind: "requirement", strength: "required" | "preferred" | "unclear", needs: { test: "experience", competency: text | null, months: integer 1-600, wording: "at_least" | "typical" } | { test: "skill", competency: text, level: "familiar" | "proficient" | "independent" } | { test: "interest", competency: text } | { test: "education", level: "secondary" | "associate" | "bachelor" | "master" | "doctorate", field: text | null } | { test: "credential", name: text, type: "license" | "certification" | "clearance" | "other" } | { test: "cohort", from: text | null, to: text | null } | { test: "authorization", what: "work_authorization" | "no_sponsorship" | "citizenship" } | { test: "status", what: "clearance_obtainable" | "veteran" } | { test: "other", summary: text } }
{ kind: "technology", name: text, demand: "in_use" | "hand_coding" | "learning" | "independent_repair", strength: "required" | "preferred" | "unclear" }
{ kind: "workflow", fact: "ai_product" | "assistance_offered" | "assistance_required" | "agent_implementation" | "delegation_permitted" | "independent_repair" | "ai_forbidden", value: "yes" | "no" | "unclear" }
{ kind: "workload", what: "typical_hours" | "peak_hours" | "weekend_work" | "on_call" | "response_minutes" | "meeting_hours" | "overtime" | "interruptions" | "customer_load" | "monitoring" | "throughput" | "repair_hours" | "time_zone_overlap_hours", value: number 0-100000 | null, obligation: "required" | "optional" | "unclear" }
{ kind: "work_style", what: "bounded_tasks" | "heavy_ownership" | "forced_output" | "repetitive_work" }
{ kind: "pay", min: text | null, max: text | null, currency: text, basis: "base" | "total" | "variable" | "equity" | "contract", period: "hour" | "day" | "week" | "month" | "year" | "project", top: "maximum" | "target", location: text | null, scope?: { applies: "general" } | { applies: "included", states: [state code, ...] } | { applies: "excluded", states: [state code, ...] } | { applies: "unknown" } }
{ kind: "deadline", on: text }
{ kind: "term", term: "overlap_hours" | "required_availability" | "exclusivity" | "problem" | "decision_maker" | "budget" | "deliverable" | "escalation_window" | "incident_liability" | "support_capacity" | "billable_unit" | "volume_commitment" | "unit_price" | "input_structure" | "output_schema" | "acceptance_test" | "revision_cap" | "payment_terms" | "fees" | "permitted_tools" | "automation" | "confidentiality" | "reuse_rights" | "demand_signal" | "experiment", says: "stated" | "forbidden" | "unclear" }
```

## Models

With a permission, Codex reads what the rules cannot: *What Codex reads*, above. Without one everything else works as before, and those postings wait. How well it reads real postings is **unmeasured** until the comparison in [release.md](release.md#after-the-release-with-the-owner) was made.

## How the text rules were removed

Until Phase 04R, *Suggest facts* guessed facts from the wording. That code is gone, and nothing replaces it behind the scenes. Its tests were handled as follows.

| | Tests |
| --- | --- |
| Removed with the text rules | 220 |
| Kept, now with recorded facts instead of guessed ones | 82 |

The postings from the removed tests are kept as data in `packages/shared/test/evaluation/corpus`, and 27 evaluations saved by the old code in `packages/shared/test/evaluation/saved` have to compute to the same result.
