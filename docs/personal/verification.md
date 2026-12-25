# Verifying a lead

Verification answers three questions about a lead you evaluated ([evaluation.md](evaluation.md)): who is behind it, whether the opening is still there, and where an application could go. You read the pages yourself and paste them. WoMA opens no address, fills in no form, calls no model, contacts nobody and adds nothing to your history.

## Use it

The **Verification** part of a lead appears after its first evaluation.

1. **Say what it is about.** Add the organization with its own domain, add the opening, and link each listing to it. Suggested matches are only suggestions, and every link and unlink stays in the history.
2. **Add supporting pages**, such as the employer's careers page. They are kept apart from listings and never judged as one.
3. **Record checks.** Each needs exact words found once in a saved text, a confidence and a date to check again.
4. **Verify.** The lead is evaluated again first, so changed terms count.

| Result | Meaning |
|---|---|
| Verified for now | Eligible, and every check stands |
| Hold | The same, but the application form is down for the moment |
| Review | Something is missing, out of date, contradictory or yours to decide |
| Closed | The employer says the vacancy is gone |
| Reject | Excluded by the evaluation or by one of your rules |
| Out of date | It was decided too long ago to act on |

None of these allows contacting anyone.

## Who may speak for whom

- A listing cannot confirm its own employer.
- A job board counts once the employer's own site links to exactly that board. A similar name on the same service is a different board.
- An agency or another site may take applications only if the employer's own site says so. Until then the original stays usable and the agency does not.
- An application address must belong to the employer or a board it uses.
- For paid work, who pays needs evidence apart from the listing and any broker, and each material term is checked.

## How long evidence counts

Counted from when the text was seen, or until the date you entered if that is sooner: where to apply 3 days; vacancy 7; remote work and what applying takes 14; authority, payer and terms 30; organization, board and conduct 180. A decision ends with the first of its checks, and after a week at the latest.

A newer record corrects an older one from the same source. Different sources that disagree are shown together.

## Conduct and your principles

Your principles stay in your private profile. Evidence is filed under a neutral category, and the comparison happens here.

- Only documented acts of the organization count. There is no way to record anything about who works there, and where they live never counts.
- An incidental connection does not exclude.
- Past, unclear or indirect matters are questions for you, not findings.
- Something about a parent, a former parent or an earlier name is shown and never carried over.
- *Not looked into* is not a pass. Neither is a weak impression that there was nothing, nor a profile without approved principles.

Your answer holds for that exact rule, scope and evidence. When one changes, you are asked again.

## What is kept

Everything is in the database and in your encrypted backup. Records are only added. Passwords, tokens and sign-in details are cut from pasted text and addresses before they are saved. Nothing is deleted automatically, and the panel says if a saved text is damaged.

## Reading pages automatically

`acquire` in `packages/db/src/verification/acquire.ts` defines how a future reader would behave: attempts on record first, three tries for outages, none after a refusal, no redirects to somebody else's page and no older copies. WoMA contains no such reader and nothing calls this. Tests use a scripted one.

## For later phases

Use `standing(decision, today)` from `@wma/shared/verification`, not the stored `outcome`. `duplicate` is separate and must stop a repeat whatever the outcome.
