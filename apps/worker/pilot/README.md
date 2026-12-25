# Discovery and application pilot

This is a separate host command. Record mode remains offline. It uses the repository's existing external capability checks in a deliberately isolated process. Never set legacy mode globally. No worker daemon, database, profile, model, mailbox client, account login or secrets are loaded. Keep the pilot directory outside the checkout.

## Read-only discovery

With Node 22+ and workspace dependencies installed, from the repository root run

```sh
(cd apps/worker && WMA_MODE=legacy node --import tsx pilot/run.ts scan)
```

With no configuration, this reads up to 30 Hacker News job stories. It does not follow story links. For employer feeds, create a private ~/.woma-pilot directory (mode 0700) and watch.json there. Replace the placeholders with actual board slugs and employer names. Omit alertsFolder unless you have a dedicated local folder. An existing mail synchronizer can deliver job alerts to it. No mailbox access is configured by the pilot.

```json
{
  "hn": true,
  "boards": [
    { "ats": "greenhouse", "slug": "example1", "employer": "Example One" },
    { "ats": "ashby", "slug": "example2", "employer": "Example Two" },
    { "ats": "lever", "slug": "example3", "employer": "Example Three" }
  ],
  "titles": ["engineer", "developer"],
  "flag": ["shift rotation"],
  "alertsFolder": "/absolute/path/to/job-alerts"
}
```

The pilot reads global boards only. A title substring and a flag are triage hints, never qualification decisions. Employer labels come from configuration. Resolve identity independently. Local intake recognizes common LinkedIn job IDs and Indeed job keys in plain text, HTML and simple quoted-printable or base64 messages, including Maildir new and cur. Only canonical links are retained. Tracking-only links, unsupported MIME encodings and jobs without recognized IDs may be missed. Counts of unresolved messages cannot detect every missing link. No scraping or application through these two sites.

Inspect ~/.woma-pilot/queue.json for full board listings, HN stories, alert links and new or changed IDs. Each scan saves a private run snapshot. Clean up historical run-*.json snapshots when no longer needed. Preserve intent and receipt files. Avoid overlapping commands. A partial scan reports failures and exits 2. A setup error exits 1. Creating ~/.woma-pilot/STOP blocks further guarded operations. The usual WMA_STOP and WMA_STOP_FILE also apply.

Optional Linux user timer after a successful scan: run `bash apps/worker/pilot/schedule.sh` once for 08:00 local time with missed-run recovery. This schedules scan only. Check `systemctl --user status woma-scan.timer`. Disable with `systemctl --user disable --now woma-scan.timer`. The timer depends on a user manager and fixed Node and checkout paths.

## Experimental form path

Only synthetic forms have been tested. Real forms may all require review. No connection to the personal ledger, screening engine or prior submissions exists yet. Do not schedule dispatch. Use only with permission on a verified supported destination after checking for prior applications. No automatic retries or unattended future-job authorization.

Install the workspace Playwright Chromium build. The command above with inspect instead of scan looks for an exact static Lever form with name, email, phone and PDF upload. It needs contact.json with string fields name, email and phone and a resume.pdf in the private directory. It does not upload them. Review the opening, form text and actual materials. Unknown controls, challenges, changed pages and other form shapes stop the path.

The dispatch command can **send real applications**. It requires approved.json, an array of up to ten individually authorized entries. Each entry must include revision and packetHash from inspect.json, formHash from its outcome and until as a UTC ISO timestamp within the next 24 hours. Never generate approvals from feed content. Each attempt reserves its destination before sending. A POST alone is insufficient for a receipt. Reconcile an intent without a receipt manually. Intent files protect only the same URL in the same local directory. The server may have processed a request even when the browser reports an error.

## Offline checks

From apps/worker run `node --import tsx pilot/check.ts` with Chromium installed. TEST_CHROMIUM optionally points at an existing test executable. All requests in the checks are simulated. No account or live application is needed.
