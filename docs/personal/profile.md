# Your profile

A private description of you, used later to judge openings. It is optional: history and reports
work without it. Open **Profile** in the menu. Nothing is approved for you, and no example values
ship with WoMA.

## Sections

Career facts, preferences, standard answers, private principles, employer decisions and
commercial. Each is versioned and approved separately. You edit a **draft**. **Approving** freezes
the items you tick as a new version, and the items you did not tick keep their approved wording.
Earlier versions stay readable. **Revoking** stops future use without changing earlier decisions.

If another tab saved first, your save is refused rather than overwriting it.

## Facts

Each fact has a state (stated, absent, unknown, disputed), a confidence, sources and a last
review. "Absent" is a gap you know about; it is not the same as unknown. A stated fact needs a
source, and a disputed one must be settled, before you can approve it.

- **Import résumé** reads pasted text with plain rules, on this machine and without a model.
  Suggestions are private and unverified, and lines it cannot place are listed.
  - A job may have its dates on the same line or on the next. The side that names a role is the
    title. If the text does not show which is which, the lines are listed and nothing is paired.
  - "AI-assisted:" in a list holds for every skill after it, until a semicolon, the next label or
    the end of the list. It may stand behind another label, as in "Languages: AI-assisted: …", or
    on a line of its own right above the list. When a note about AI does not show what it covers,
    as in "(all AI-assisted)", none of that list is suggested and its words are listed as they are.
    Skills under a label such as "Learning" are listed for you to enter.
  - Projects need no date and no employer. A fellowship is marked as one and is not paid work.
  - It never guesses education, credentials, lengths of time or who did the work. An exact end date
    is read as the last day worked, so the stored period ends the day after.
  - The preview compares each field with your draft: new, already there, fills a blank, or
    disagrees. What the text does not mention is kept. For a disagreement you choose which stands,
    or keep both as disputed. Your own wording, notes and ids stay, and the same text again changes
    nothing.
- **Time worked** counts complete months, once per overlap, and never rounds up. A period ends on
  the first day after it. "2020-01" does not say which day, so you see a proven and a possible
  figure. Engineering time uses the dates you were actually working. With only paper employment
  dates, nothing is proven. Active work outside a job's employment dates never counts, and dates
  that cannot agree must be corrected before you approve them, also after an import. Furlough and leave come off. Fellowships, training and projects do not
  count as paid engineering.
- Work an agent wrote does not show that you can do it alone. One skill never implies another.

## What can leave

**What a draft could use** on the overview is the complete list: the approved wording of facts you
marked public, and evidence a client agreed to. Notes, preferences, principles, employer decisions,
minimums, costs, sources and gaps are never in it. A hobby project cannot be a client reference.

## Pay, answers and demographic questions

The most specific minimum applies: an employer exception, then channel and arrangement, then
channel, then arrangement, then one for everything. The same order settles several exceptions for
one employer. Two minimums for exactly the same scope are refused. An agency minimum does not apply elsewhere, and there is no general floor unless you
write one. An answer that is unknown, missing or contradictory goes to you. Demographic questions
follow the fixed refusal policy, so the profile will not store answers to them.

## Contradictions

Two preferences that cannot both hold are refused when you approve them, for example *only fully
remote* beside a list of offices, or a language you both refuse and are willing to write. What the
preferences about workplaces, writing by hand and gaps do is in [evaluation.md](evaluation.md).

## For later phases

A decision freezes a manifest: the approved version of each section plus the evaluation date.
Opening it later gives the same content even after new approvals or revocations.
`@wma/shared/evaluation` defines what each evaluation pins.

## Check it yourself

```
pnpm --filter @wma/shared test test/owner-profile
pnpm db:test-up && pnpm db:test-reset
pnpm --filter @wma/db exec vitest run test/owner-profile.test.ts
pnpm test:personal        # browser walkthrough, restart, encrypted backup and restore
```

## Limits

- The profile is encrypted in backups, but in the running database it is protected only by your
  account on this machine and the owner sign-in.
- Résumé reading handles plain text only. Pasting is the only way in; there is no file upload.
- `last review` is shown, but nothing expires on its own.

## Rollback

Migrations `0025_inference_operations` and `0026_owner_profile` only add tables. To go back, stop
WoMA, take a backup, and run the previous version: it ignores the new tables. Do not drop them if
you want to keep what you entered.
