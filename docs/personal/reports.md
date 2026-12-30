# Reports and exports

Reports are frozen, scoped views of the [ledger](ledger.md). There are three, and a report
never mixes them:

| Report | Reads | Purpose | Template |
|---|---|---|---|
| Employment history | Employment activity only | Counts and rows for a period, by activity date | `employment-history/1` |
| Weekly work-search log | Only the employment actions you selected for each week | A personal log of work-search activity, one week per page set | `work-search-log/1` |
| Commercial history (private) | Commercial activity only | Proposals, engagements, deliveries, payments and ideas, kept apart from any work-search report | `commercial-history/1` |

The report type is a closed list, and the server works out which domains it may read before it
queries anything. No request parameter can widen an employment report to commercial data, or
the reverse. A ZIP can include only evidence linked inside the report's own domain.

## Operator guide

1. **Record.** Add activity as it happens (**Record**), or import earlier history (**History →
   Import**). Undated activity is fine and stays undated.
2. **Attach.** Link a receipt or confirmation page to an application from its detail page, and
   say what the file shows. A redacted copy is a separate file. Choosing one never includes the
   other.
3. **Review.** **Reports → Overview** prepares an employment history for a preset or custom
   period (up to 731 days). Filters are kept in the address bar. Each row links to its ledger
   record. Undated rows and anything after the period are listed separately and never counted.
4. **Select the week.** **Reports → Weekly log** starts with nothing selected. Tick the actions
   that belong in that week's log:
   - Actions you did yourself can be ticked directly.
   - Assisted actions need "I reviewed this entry" first.
   - Autonomous actions, unknown ones and non-actions (for example an outcome) cannot be selected.
   - If a selected record is corrected later, it is marked "Changed since selected" and is not
     counted until you reconfirm it.

   You can enter the number of searches you were told to make (or mark it unknown or exempt).
   It applies from a Sunday onward, and earlier entries stay as history. The log shows that number and the
   difference, and never says whether a week meets any requirement.
5. **Preview.** Prepare the log or report. What you see is frozen: a snapshot with a hash, the
   template version, the period, the time zone and the ledger position it read.
6. **Export.** The default is a PDF with no attachments. You can add CSV and JSON, and bundle
   everything in a ZIP with individually chosen evidence files. The panel lists what will be
   saved before anything is written. A report is incomplete when a linked receipt of a
   listed action is missing or damaged (an action that never had one is fine), and a weekly log
   also when it covers a partial week, has no actions, misses fields or has a stale selection.
   It can only be exported after you tick the explicit draft confirmation. How each file then
   shows it:
   - **PDF:** "DRAFT — INCOMPLETE" on every page, with the omissions in the notes on the first.
   - **JSON:** `incomplete: true`, with the omissions in `warnings`.
   - **ZIP:** the omissions in `manifest.json`, whatever report files it holds.
   - **CSV:** nothing. It holds a header and rows only, so a CSV shared on its own does not say
     that it is a draft or what is missing. Send the PDF or the ZIP with it.
7. **Correct.** Fix the record in the ledger (corrections are revisions with a reason). The
   frozen report does not change. It shows "Records changed after this report was frozen".
8. **Reissue.** "Prepare revision N" freezes a new revision in the same chain. Earlier
   revisions and their files stay available and unchanged.
9. **Restore.** Reports, export records and export files are part of the encrypted backup. After
   a restore, the same files download with the same bytes (checked by `pnpm test:personal`).

The home page shows the current and previous week, and reminders you entered (filing,
payment requests, records, retention). Reminder states (coming up, due, overdue, snoozed,
done) come from the local date and are checked again when the date changes. Repeating the same
reminder does not create a duplicate. Nothing is looked up from an agency or website.

## Weekly log fields

The weekly log is **not an agency form**. It is a personal record with the fields state
work-search logs commonly ask for (for example, Texas Workforce Commission logs), so you can
copy from it. Each week starts a new page set, and the claimant name and week repeat on
continuation pages.

| Log field | Source |
|---|---|
| Name | The name in your approved profile, or what you type over it on the Weekly log screen. |
| Claimant ID | Always blank; complete it privately on paper. WoMA never asks for ID numbers. |
| Week (Sunday through Saturday) | The selected week. |
| Number of activities required | Your requirement entry for that week: a number, "Exempt" or "Unknown". |
| Date of activity | Activity date in the report's time zone. |
| Activity | Applied for a job, Interviewed, Contacted an employer, Attended a job fair or Other work-search activity, from the action. |
| Type of job | Role title. |
| Employer, service or agency | Organization display name. |
| Street or internet address | Contact street, otherwise the posting address (scheme, host and path only): the activity's own, else the one its opportunity was recorded with, so a follow-up interview needs no retyping. |
| City, State, ZIP, Phone, Person contacted, Email, fax or website | The activity's contact snapshot. |
| Posting intermediary | Contact snapshot (a job board or agency, if you entered one). |
| Contact method | Online, Email, Phone, In person, Mail, Fax, Video, Other or Unknown. |
| Result | The action's result in words. |

When you record that you applied, WoMA looks up the employer's phone number and address with its next turn of the clock, usually within some ten minutes, and adds them to the entry as a revision of its own. It takes only what the employer's own site says, or two other sites, and changes nothing that you wrote. They are kept on the record of the employer too, so the next application there needs no search, and a number that you correct in an entry counts from then on. Tick the entry for the week after that, or confirm it again. The notes of the log name what is still blank: your name, a phone number, or the city, state and ZIP.

The footer reads "prepared by you; not filed or certified", and no page claims approval,
eligibility or compliance.

## What files contain

Every format is built by allowlist from the same frozen rows:

- Every row has a public row id (a salted hash that is stable within a revision chain) instead of any internal id.
- Posting addresses are cut to scheme, host and path, so tracking parameters and tokens are dropped.
- Filters apply to every listed row, including the later events shown for context. A receipt
  still counts for its submission when it is linked to a confirmation the filters leave out.
- A selected action left out of a weekly log because it changed is reported as a number only.
  Which one it was appears on the report's screen, never in a file.
- Never included: private notes, authorization references, file names, internal ids, exclusion
  reasons and other domains.

**PDF.** Local rendering with pdf-lib and the bundled DejaVu fonts (embedded and subset, no
remote assets). Text is real and searchable. Pages are US Letter with wrapped cells, so long
names and links are never clipped, and every page is numbered. A character the font
cannot show (for example CJK) appears as `?`, and the document says how many were replaced. The
CSV and JSON keep the original text. Document metadata holds only the title and producer.

**CSV.** UTF-8 with CRLF line endings and every cell quoted. A spreadsheet could run a cell as a
formula, so one leading apostrophe is added when a cell starts with `=`, `+`, `-` or `@` (also
after leading whitespace), or with a tab or carriage return. To get the original back, remove
exactly one leading apostrophe from cells where what follows starts that way. Stored records
are never changed. A CSV carries no notes, warnings or draft label (see Export above).

**JSON.** `schema: "woma.report/1"`, with the type, template, revision, period, filters
(selected-record filters appear only as "one selected record"), counts, weeks with their row
ids, rows, undated and later rows, warnings, the `incomplete` flag and `included_row_ids`.

**ZIP.** The chosen report files as `report.pdf`, `report.csv` and `report.json`, plus chosen
evidence under generated names (`evidence/01-receipt.txt`, and so on). Original file names are
never used. `manifest.json` lists every other entry with its SHA-256, size and row id, and
lists the omissions. It does not list or hash itself. The ZIP is unpacked and checked against
the manifest before it is saved. If a chosen file changed since the preview, nothing is saved
and you are asked to prepare a fresh revision. Evidence files are included as stored, and
nothing inside them is scrubbed.

Downloads are `attachment`s with `Cache-Control: private, no-store`, `nosniff` and a sandboxing
CSP. A stored file is re-hashed on every download and refused if it changed on disk. Repeating
an export with the same request key returns the first result without writing anything again.
Rendering has a time budget. A failure or timeout saves nothing.

### Checking the PDF layout by eye

The API tests render a 45-row, multi-page employment history (long Unicode names and links)
and a seven-action weekly log, and extract their text. To look at the pages:

```sh
mkdir -p /tmp/woma-pdf
WOMA_KEEP_PDF=/tmp/woma-pdf TEST_DATABASE_URL=postgres://wma:wma@127.0.0.1:55432/wma_test \
  pnpm -F @wma/api exec vitest run test/personal-reports.test.ts -t long
pdfinfo /tmp/woma-pdf/long-employment.pdf      # US Letter, 12 pages
pdftoppm -r 100 -png -f 1 -l 1 /tmp/woma-pdf/long-employment.pdf /tmp/woma-pdf/first
pdftoppm -r 100 -png -f 6 -l 6 /tmp/woma-pdf/long-employment.pdf /tmp/woma-pdf/middle
pdftoppm -r 100 -png -f 12 -l 12 /tmp/woma-pdf/long-employment.pdf /tmp/woma-pdf/last
pdftoppm -r 100 -png /tmp/woma-pdf/long-weekly.pdf /tmp/woma-pdf/weekly
```

Check that:

- every continuation page repeats the report (and, on the weekly log, the week and the name)
  with "(continued)";
- long names and links wrap inside their cells;
- no row is cut at a page break;
- the claimant ID field is blank;
- every page is numbered "Page n of N".

The data is synthetic.

## Storage

| Table | Holds | Changes |
|---|---|---|
| `report_snapshots` | Frozen report data, its hash, request, template, revision chain (`root_id`, `parent_id`) | Only `filing_date` and `hold`. |
| `report_exports`, `report_files` | Each export request and its files (format, generated name, SHA-256, size, storage key) | Never. |
| `report_selections` | Your weekly selections (employment activities only, enforced by a foreign key and a check) | Reconfirm updates the revision; deselecting deletes. |
| `report_requirements` | Requirement entries, as history | Never. |
| `report_reminders` | Reminders | Only acknowledgement and snooze. |

All tables use forced row-level security per tenant. Export files live under
`reports/<tenant>/<snapshot>/` in the instance's file storage, beside ledger evidence. They are
written to a temporary name, then renamed into place.

**Retention.** Nothing is deleted automatically. A report with a filing date suggests a review
no earlier than a year after it. A report marked "Keep" (appeal, hold or open question) or
without a filing date shows only "keep".

## Migration and rollback

Migration `0024_reports.sql` adds the tables above. It changes no existing table. To roll back,
stop the instance, keep its encrypted backup and run the earlier code against a restored copy.
Earlier code ignores the report tables. Do not drop them in place.
