# Judging leads

Leads are openings you supply yourself. WoMA keeps the text, helps you record what it says, and compares that with your approved profile. It happens on this machine. WoMA never opens the address, calls a model, contacts anyone or adds an activity to your history.

## Use it

1. **Leads → Add a lead.** Choose the kind of work and paste the full text. You can save an address alone, but it cannot be judged. Sign-in details and tokens are removed from the address.
2. **Read it.** Each fact cites the line it stands on. *Suggest facts* applies plain rules and always leaves the checking to you. Mark every other line as *Nothing relevant*, say how complete the text is, and tick that you checked it.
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
- Pay changes the pay finding and nothing else. A figure for your home state is used before one for everywhere, and one for another state never counts. If it is not clear which applies, pay is left to verify. *Suggest facts* keeps words such as "outside Ohio" or "in Canada" with the figure, and such a figure neither meets nor misses your minimum. It settles a place or a way of working only when the whole sentence is in a plain form it knows and nothing beside it is unread. It reads the posting sentence by sentence, and a line break never settles anything a full stop would not. Each sentence with a pay figure becomes its own fact, except a bonus, equity or other award: that is suggested only when it states its own rate, and never as base pay. A figure whose period is not clear is not suggested, but it leaves open any figure of the same kind and currency whose place it may share. How often pay is paid out is not taken for the period. Anything else is left open for you.
- Several listings of one job are judged one by one. A reason found on one never clears or silently rejects another. Waiving a point does not clear a lead while another listing proves a reason to reject the job. Only a waived technology point also counts on the other listings.

## What is kept

Text, readings, evaluations and decisions are only ever added. An evaluation refers to the exact text, reading and approved profile versions it used, and *Compute again* checks that it still gives the same result. Evaluations made by an older set of rules stay readable.

All of it is in the database, so your encrypted backup includes it.

## Pilot calculator

**Leads → Pilot calculator** projects what a small paid service would leave per period and per hour, before taxes. An empty box means unknown, and the result then says so. Nothing is saved.

## Models

`packages/llm/src/lead-extraction.ts` can turn a model's reading into an unchecked draft, but no screen or route uses it, and the model gate refuses every live call ([inference.md](inference.md)). It is tested with a fake.
