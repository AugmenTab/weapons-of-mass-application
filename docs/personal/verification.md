# Verifying a lead

Verification answers three questions about a lead you evaluated ([evaluation.md](evaluation.md)): who is behind it, whether the opening is still there, and where an application could go. You read the pages yourself and paste them, or let a discovery run read the ones you named in its settings ([discovery.md](discovery.md)). The app itself opens no address. Nothing here fills in a form, calls a model, contacts anybody or adds to your history.

## Use it

The **Verification** part of a lead appears after its first evaluation.

1. **Say what it is about.** Add the organization with its own domain, add the opening, and link each listing to it. Suggested matches are only suggestions. They come from the text that was last evaluated, so evaluate a lead again after saving a newer one. Every link and unlink stays in the history.
2. **Add supporting pages**, such as the employer's careers page. They are kept apart from listings and never judged as one.
3. **Record checks.** Each needs exact words found once in a saved text, a confidence and a date to check again.
4. **Verify.** The lead is evaluated again first, so changed terms count.

| Result | Meaning |
|---|---|
| Verified for now | Eligible on every listing of the job, and every check stands |
| Hold | The same, but the application form is down for the moment |
| Review | Something is missing, out of date, contradictory or yours to decide |
| Closed | The employer says the vacancy is gone |
| Reject | Excluded by the evaluation or by one of your rules |
| Out of date | It is too old, or something it rested on has changed |

None of these allows contacting anyone. An address to apply to is shown only for an opening that is verified today and that you have not applied to. That a publisher may collect applications is said separately.

A reason against the job on one listing, an open question about the job, or your own skip holds for every copy of it. A listing that is excluded only for itself, such as an anonymous repost, leaves an independent original usable.

## Who may speak for whom

- No listing can confirm its employer, including one on the employer's own site. It takes a page somebody else put up: its own site and its boards are its own word.
- A "no" from the employer counts even when the same record quotes other pages, and an expired or weak one stays open until something newer clears it.
- What the employer says about remote work counts for the opening, whoever lists it. A direct listing needs no second confirmation, but a contradiction reopens it.
- A job board counts once the employer's own site links to exactly that board. A similar name on the same service is a different board, and an address that names two boards counts for neither. So does one whose path is not a known page of that board.
- Without a link to the board, a link on the employer's own site to one posting counts for that posting alone: same provider, region, board and number. It says nothing about any other job on that board, who the employer is, its conduct, or whether the vacancy is still open. Each of those needs its own check as before. If the site disowns the board or that job, the link is worth nothing.
- An agency or another site may take applications only if the employer's own site says so. Until then the original stays usable and the agency does not.
- An application address must belong to the employer or a board it uses. It must also agree with the posting number of every listing of the opening on those pages. An address with two numbers counts for none, and listings of one opening whose numbers contradict each other leave it in review, whatever the route.
- For paid work, who pays needs evidence apart from the listing and any broker, and each material term needs the client's own words or an explicit *does not apply*. A broker's account of them settles nothing.

## How long evidence counts

Counted from when the text was seen, or until the date you entered if that is sooner: where to apply 3 days; vacancy 7; remote work, what applying takes and a link to one job 14; authority, payer and terms 30; organization, board and conduct 180. A decision ends with the first of its checks, with the next change that is already on record, and after a week at the latest. It also ends as soon as evidence, a link, a check, your profile or an answer it rests on changes.

A newer record corrects an older one from the same source. Different sources that disagree are shown together.

## Conduct and your principles

Your principles stay in your private profile. Evidence is filed under a neutral category, and the comparison happens here.

- Only documented acts of the organization count. There is no way to record anything about who works there, and where they live never counts.
- An incidental connection does not exclude.
- Findings keep their scope. Something about one division neither excludes nor clears another, and a listing that does not mention a matter clears nobody.
- Whether a role would contribute is recorded for one opening, and for one division if you name it. Sources that disagree, one source that answers differently for the division and the whole, a weak one alone, or an act that is over leave it a question for you.
- Past, unclear or indirect matters are questions for you, not findings.
- Something about a parent, a former parent or an earlier name is shown and never carried over.
- *Not looked into* is not a pass. Neither is a weak impression that there was nothing, nor a profile without approved principles.

What public pages say about an employer can also settle a principle, but only with a research standard you reviewed and switched on: [employer-research.md](employer-research.md). Until then it is shown and decides nothing. It never replaces a check you recorded; where the two disagree, you are asked.

Your answer holds for that exact opening, rule, scope and evidence. When one changes, you are asked again.

## Checks recorded by rules

Each names its rule in the list of recorded checks. Only the discovery command can record one, and the words are looked up in the saved text like yours.

| Rule | Records | From |
|---|---|---|
| `configured-employer/1` | The organization | Your settings, when the posting names the same employer |
| `posting-number/2` | The opening and the link to it | Provider, region, board and number together, never the title. Two boards with one number are two openings |
| `board-link/6` | That the employer uses the board | A careers link to exactly that board on the employer's own site, such as *Open jobs*. Words on the page are never taken for a link. It has to be a link that the page shows, not one that is hidden, crossed out or inside a text field. On a page that warns or disowns anything of the kind, none counts |
| `job-link/1` | That the employer's own site lists this one posting | A link the page shows to exactly that posting, when no page links to the board. The link has to say the title of the posting, or that it is for applying. One that stands with words such as *filled* or *past* is left out, and so is every link on a page that warns of anything of the kind |
| `reference-page/6` | Identity, or that nothing was found under a principle | Your exact sentence, as a whole paragraph or complete within one, shown on a page you named. A line break does not separate it from what stands before. An unfinished line before it, or words near it such as *false*, *not* or *revoked*, leave it open |
| `listed-today/1` | Vacancy and where to apply | The board's own interface, in the same run |
| `employer-board-says/1` | Remote work | The posting on that board |
| `form-fields/6` | What applying takes | The fields of the one application form of that posting. A required question with free text, a file or a kind of field nobody described stays unclear, and so does one that does not say whether it is required, or a mark such as `*` that cannot be matched to its field. A form that cannot be told for certain is not read |

What an earlier version of a rule recorded stays on record and no longer counts. A rule records nothing once you saved another text of the posting: then the text is for you to compare.

A link you made or took back is never replaced. If you linked the listing to an opening that is not clearly this posting, it waits for you. A rule records what a page shows on that day; choosing which pages deserve that trust is your decision, made once in the settings.

## What is kept

Everything is in the database and in your encrypted backup. Records are only added. Passwords, tokens and sign-in details are cut from pasted text and addresses before they are saved. Nothing is deleted automatically, and the panel says if a saved text is damaged.

## Reading pages automatically

`acquire` in `packages/db/src/verification/acquire.ts` defines how a reader behaves: each try claimed on record first so two readers never read twice, three tries and nine requests in all, none after a refusal, no redirects to another page or posting, no older copies and no answers that arrive after their claim ran out. The only reader is `apps/worker/src/personal/pages.ts`, which the discovery command uses for the hosts in your settings and for public application forms.

## For later phases

Use `currentDecision` from `packages/db/src/verification`, not the stored `outcome`. `duplicate` is separate and must stop a repeat whatever the outcome.

A decision made by earlier rules is shown as it was made and always asks to be made again. `reproduce` answers it with `matches: null` and `unsupported_ruleset`; it is never computed by newer rules.
