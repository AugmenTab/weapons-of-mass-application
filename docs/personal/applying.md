# Applying: `pnpm personal:apply`

Sends an application you approved, once, and keeps its receipt. It is a separate command that you start. The app itself opens no form and sends nothing.

**No real application was ever sent with it.** Everything here was tested in a real browser against an endpoint on the same machine that stands in for the job board.

## The steps

| | |
|---|---|
| 1. File your resume | As evidence, a PDF with the label *Resume*. The newest one is used |
| 2. `pnpm personal:apply prepare <lead>` | Opens the form of a lead that is verified today, reads its questions and fills in nothing. `<lead>` is the last part of the lead's address in the app |
| 3. **Applications** in the app | Shows every question, what would be sent, and where that comes from. Approve that version, or take the approval back |
| 4. `pnpm personal:apply send` | Sends each approved version once. At most five in 24 hours |
| 5. **Applications** again | The receipt, with the entry in your history. `status` prints the same in short |

An approval is for one version, holds for 24 hours and ends when it is used, also when nothing was sent in the end. Approving twice is one approval, and taking it back leaves none.

## What is filled in

Only something you approved, in the form's own words. A question is matched as a whole, apart from capitals, spaces, the mark for a required question and the mark at its end. Name, email, phone and current location come from your facts. Every other answer needs an approved answer to exactly that question, and for a choice exactly that option. Nothing is guessed, shortened or written for you.

These stop it, and the page says which question it is:

- a required question without an approved answer, or with two different ones
- anything that asks you to agree, certify, sign or accept, even when an answer to it is approved. That includes agreeing by sending, wherever the page says so: in the form, beside it, on the button or in a hidden part. A cookie notice that says you agree by going on counts too
- personal details such as gender or disability that cannot be declined
- a second required file, several pages, a part that could not be read
- a check that a person is there. It is never solved or passed around

Optional questions without an answer stay empty. What the page sends by itself, without showing it, is listed with its value. If such a value is another one the next time, the version you approved no longer fits and nothing is sent.

## Before, during and after

Everything is checked twice: when the posting is reserved, and again right before the first character is typed. Your approval, its end, the stop flag, the version, the decision on the lead, the address, your profile, and whether you applied already, in your history or in the earlier app.

The page can reach only its own site. Before anything is typed, every connection is closed, so a page that saves or reports while it is filled in reaches nobody. The whole form is then read once more. Nothing it asks, says or would send may have changed. Then one connection opens for one request, to the address in the version you approved. That request is compared with the approved version before it leaves, down to the bytes of the resume. The browser cannot repeat it, also not when the connection breaks. An answer that would carry the form to another place is cut off.

| State | Meaning | Sent again? |
|---|---|---|
| Not sent | Certain: no request left | After you approve it again |
| Received | A new page came back that said so, named exactly this job, gave one number and said nothing against it | Never |
| Not accepted | The site refused it | Never |
| Unclear | It may have arrived. Also after a crash while sending | Never |

A thank-you page alone is *Unclear*, and so is one that also speaks of an error, something missing or another job. When a confirmation comes later, enter it at the attempt. Your history then gets one entry, dated when it was sent. It says whether the confirmation came from the site or from you. While an attempt is unclear, the same posting cannot be recorded by hand, corrected into another entry or restored, since it would count twice.

An application enters the history as *autonomous*, with your approval, the attempt, the version and the receipt.

## Stopping and recovering

- `touch ~/.local/share/woma/STOP` or `WMA_STOP=1` stops it before the next step and blocks every request that has not left.
- After a crash, `send` first settles what was left open: free again when nothing was typed, *Unclear* otherwise. That takes up to ten minutes after the crash.
- When the confirmation came but its file could not be saved, the entry stands. The next `send` files the receipt, or the button at the attempt does. Neither sends anything again.
- A restored backup holds no approval, because it cannot know what was sent since. **Before you approve something in a restored copy, check that it was not sent after the backup.**

## Not covered

Only Lever forms. Many real ones have a check that a person is there, and those stop at step 2. Accounts, codes, letters, follow-ups and messages to anyone are not part of this. Whether a real site's answer counts as *Received* is unknown: most show a thank-you without a number, which stays *Unclear* until you enter a confirmation.
