# Applying

Sends an application you approved, once, and keeps its receipt. It is a separate service, `applications`. Run the commands in `deploy/personal`. The app itself opens no form and sends nothing. If you allow it, the same command also applies by itself after a discovery run: see *Without asking each time*.

**No real application was ever sent with it.** Everything here was tested in a real browser against an endpoint on the same machine that stands in for the job board.

## The steps

| | |
|---|---|
| 1. File your resume | As evidence, a PDF with the label *Resume*. The newest one is used |
| 2. `docker compose run --rm applications prepare <lead>` | Opens the form of a lead that is verified today, reads its questions and fills in nothing. `<lead>` is the last part of the lead's address in the app |
| 3. **Applications** in the app | Shows every question, what would be sent, and where that comes from. Approve that version, or take the approval back |
| 4. `docker compose run --rm applications send` | Sends each approved version once. At most five in 24 hours |
| 5. **Applications** again | The receipt, with the entry in your history. `status` prints the same in short |

An approval is for one version, holds for 24 hours and ends when it is used, also when nothing was sent in the end. Approving twice is one approval, and taking it back leaves none.

## What is filled in

Only something you approved, in the form's own words. A question is matched as a whole, apart from capitals, spaces, the mark for a required question and the mark at its end. Name, email, phone and current location come from your facts. Every other answer needs an approved answer to exactly that question, and for a choice exactly that option. Nothing is guessed, shortened or written for you.

These stop it, and the page says which question it is:

- a required question without an approved answer, or with two different ones
- anything that asks you to agree, certify, sign or accept, even when an answer to it is approved. That includes agreeing by sending, wherever the page says so: in the form, beside it, on the button or in a hidden part. A cookie notice that says you agree by going on counts too
- personal details such as gender or disability that cannot be declined
- a question the page has already answered, such as a ticked box or a chosen option, when you approved no answer to it
- two parts of the form that send under one name
- a second required file, several pages, a part that could not be read
- a check that a person is there. It is never solved or passed around

Optional questions without an answer stay empty. What the page sends by itself, without showing it, is listed with its value. The version also holds the name and the value every control sends, since a choice can send something else than it says. If any of it is another one the next time, the version you approved no longer fits and nothing is sent.

## Without asking each time

Off until you turn it on under **Applications**, and off again by itself. You say:

- which employers, by their web domain, or every one that is verified
- which of your facts and answers may be given away. Nothing is ticked for you
- how many a day, at most five, and for how many days, at most thirty

It covers only that, only Lever forms, and only with the resume, the profile and the rules of that moment. When you approve any change to your profile, or file another resume (also the same file under another name), it covers nothing until you give it again. If something changes while you look at the choices, nothing is allowed and you decide again. **Turn off** also stops one that is already filled in, up to the moment it leaves. The same is true when you take back your approval for a single one, or when its time runs out. While a single one is being filled in, **Take back** is with it under *Attempts*.

The service `applications-schedule` does the rest, and it is off until you turn it on: `docker compose run --rm admin schedule applications on`. It looks every five minutes whether a discovery run ended, and then runs `docker compose run --rm applications auto` once. For every opening that is verified today and was not tried before, it opens the form, puts the version together and asks the permission. What is not covered, or has a question for you, waits under **Applications** like any other. One that fails costs only itself. There is one pass for each discovery run, and the page shows what the last one came to. *Waiting for you* names every job a pass could not send, with the reason and the question it is about, until it is sent or was not verified for two weeks.

A pass opens at most 25 forms, also when it breaks off and another run goes on with it. Jobs that had no turn yet come first, then those whose turn was longest ago, so jobs that wait for you do not hold up the others.

Every limit and check of an application you approve yourself applies here as well. The daily limit counts both kinds.

## Before, during and after

Everything is checked twice: when the posting is reserved, and again right before the first character is typed. Your approval, its end, the stop flag, the version, the decision on the lead, the address, your profile, and whether you applied already, in your history or in the earlier app.

The page can reach only its own site. Before anything is typed, every connection is closed, so a page that saves or reports while it is filled in reaches nobody. The whole form is then read once more. Nothing it asks, says or would send may have changed. Then one connection opens for one request, to the address of this posting's own form. That request is compared with the approved version before it leaves, down to the bytes of the resume. The browser cannot repeat it, also not when the connection breaks. An answer that would carry the form to another place is cut off.

| State | Meaning | Sent again? |
|---|---|---|
| Not sent | Certain: no request left | After you approve it again |
| Received | A new page came back that said so, named exactly this job and gave one number, and every sentence on it is one WoMA knows | Never |
| Not accepted | The site refused it | Never |
| Unclear | It may have arrived. Also after a crash while sending | Never |

A thank-you page alone is *Unclear*, and so is one with a single sentence WoMA does not know. A failure can be worded in any way, so it does not guess. When a confirmation comes later, enter it at the attempt. Your history then gets one entry, dated when it was sent. It says whether the confirmation came from the site or from you. While an attempt is unclear, the same posting cannot be recorded by hand, corrected into another entry or restored, since it would count twice.

An application enters the history as *autonomous*, with your approval, the attempt, the version and the receipt.

## Stopping and recovering

- `docker compose run --rm admin stop` stops it before the next step and blocks every request that has not left.
- After a crash, `send` first settles what was left open: free again when nothing was typed, *Unclear* otherwise. That takes up to ten minutes after the crash.
- When the confirmation came but its file could not be saved, the entry stands. The next `send` or `auto` files the receipt, or the button at the attempt does. Neither sends anything again.
- `docker compose run --rm admin schedule applications off` ends the schedule. Turning the permission off is enough to keep it from applying.
- A restored backup holds no approval and no standing permission, because it cannot know what was sent since. **Before you approve something in a restored copy, check that it was not sent after the backup.**

## An instance that ran an earlier version of pull request 12

This only concerns an instance that was started from that branch before it was merged. One that comes from `main` has everything. These commands are for that older instance on the host, before it is moved ([operating.md](operating.md)).

- **Prepared applications** from before cannot be approved or sent. The page says so and names the command to prepare them again. Attempts and receipts are not affected.
- **One index may be missing**, because the migration was changed after it had run there. It is a second lock on "one approval, one attempt", which the code checks in any case. To add it, make a backup first, and put the name of its Docker project in place of `PROJECT` (`find-older.sh` lists its container):

```bash
docker exec PROJECT-postgres-1 psql -U woma_owner -d woma -c "select authorization_id, count(*) from application_attempts group by 1 having count(*) > 1"
docker exec PROJECT-postgres-1 psql -U woma_owner -d woma -c "create unique index if not exists application_attempts_one_per_word on application_attempts using btree (tenant_id, authorization_id)"
```

The first command should list nothing. If it lists something, an approval was used twice under the old rule. The index cannot be added then, and nothing has to be done: those attempts are history, and the code allows no new ones.

## Not covered

Only Lever forms. Many real ones have a check that a person is there, and those stop at step 2. Accounts, codes, letters, follow-ups and messages to anyone are not part of this. Whether a real site's answer counts as *Received* is unknown: most show a thank-you without a number, which stays *Unclear* until you enter a confirmation.
