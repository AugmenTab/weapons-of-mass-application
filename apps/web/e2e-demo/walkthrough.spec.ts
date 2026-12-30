import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { guardEgress, signIn } from '../e2e-personal/support';

/**
 * The walkthrough from docs/personal/README.md, driven end to end in one browser session by
 * `pnpm personal:demo` against a disposable instance. Every name, date, address and file below is
 * synthetic. Each step saves a captioned screenshot; the downloaded exports are kept beside them.
 */
const OUT = process.env.WMA_DEMO_OUT;
if (!OUT) throw new Error('run through pnpm personal:demo (WMA_DEMO_OUT is not set)');
const FILES = join(OUT, 'files');
mkdirSync(FILES, { recursive: true });
const MIXED = join(import.meta.dirname, '../../../packages/db/test/fixtures/ledger/mixed.csv');

interface Step {
  n: number;
  title: string;
  caption: string;
  shot: string;
  files: string[];
}
const steps: Step[] = [];

async function shot(page: Page, title: string, caption: string, files: string[] = []) {
  const n = steps.length + 1;
  const name = `${String(n).padStart(2, '0')}.png`;
  await page.screenshot({ path: join(OUT!, name), fullPage: true });
  steps.push({ n, title, caption, shot: name, files });
  writeFileSync(join(OUT!, 'steps.json'), JSON.stringify(steps, null, 2));
}

async function download(page: Page, link: RegExp): Promise<string> {
  const [d] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: link }).first().click(),
  ]);
  const name = d.suggestedFilename();
  await d.saveAs(join(FILES, name));
  return `files/${name}`;
}

test.setTimeout(240_000);

test('walkthrough: record, import, report, weekly log, export, revise, commercial, reminders', async ({
  page,
}) => {
  const done = guardEgress(page);

  // 1. Sign in.
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'This week' })).toBeVisible();
  await shot(
    page,
    'Sign in: Record mode',
    'Signed in with the owner secret. Record mode is shown on every page: nothing leaves this machine, and no job board, employer or agency is ever contacted.',
  );

  // 2. Record an application with a receipt, then a follow-up interview.
  const receipt = join(FILES, 'synthetic-receipt.txt');
  writeFileSync(receipt, 'Synthetic receipt: Willow Example received your application.\n');
  await page.getByRole('link', { name: 'Record', exact: true }).click();
  await page.getByLabel('Employer').fill('Willow Example');
  await page.getByLabel('Role').fill('Platform Engineer');
  await page
    .getByLabel('Posting address (optional)')
    .fill('https://willow.example/jobs/7?utm_source=board');
  await page.getByLabel('Date', { exact: true }).fill('2026-12-15');
  await page.getByLabel('Result').selectOption('submitted');
  await page.getByLabel('Choose files, or drop them here').setInputFiles(receipt);
  await page.getByLabel('What it shows').fill('The employer receipt for this application');
  await shot(
    page,
    'Record an application',
    'The quick-entry form: employer, role, posting address, date, result and an optional receipt. It takes well under a minute.',
  );
  await page.getByRole('button', { name: 'Record activity' }).click();
  await expect(page.getByRole('heading', { name: 'Application: Platform Engineer' })).toBeVisible();
  const applicationUrl = page.url();
  await page.getByRole('link', { name: 'Add interview', exact: true }).click();
  await page.getByLabel('Date', { exact: true }).fill('2026-12-17');
  await page.getByLabel('Result').selectOption('completed');
  await page.getByLabel('How').selectOption('video');
  await page.getByRole('button', { name: 'Record activity' }).click();
  await expect(page.getByRole('heading', { name: 'Interview: Platform Engineer' })).toBeVisible();
  await shot(
    page,
    'Follow-ups reuse the opportunity',
    'An interview added from the application: the employer and role carry over, and the timeline shows the application, its receipt and the interview.',
  );

  // A commercial proposal, recorded the same way but kept apart from employment.
  await page.goto('/ledger/new');
  await page.getByLabel('What was it for?').selectOption('deliverable:batch');
  await page.getByLabel('What happened?').selectOption('proposal');
  await page.getByLabel('Client or counterparty (optional)').fill('Maple Example');
  await page.getByLabel('Opportunity label').fill('Spreadsheet cleanup');
  await page.getByLabel('Date', { exact: true }).fill('2026-12-14');
  await page.getByLabel('Result').selectOption('submitted');
  await page.getByLabel('Amount').fill('250.00');
  await page.getByLabel('Basis').selectOption('per_batch');
  await page.getByRole('button', { name: 'Record activity' }).click();
  await expect(page.getByRole('heading', { name: 'Proposal: Spreadsheet cleanup' })).toBeVisible();

  // 3. Import an earlier history, then see the two separate histories.
  await page.getByRole('link', { name: 'History', exact: true }).click();
  await page.getByRole('link', { name: 'Import', exact: true }).click();
  await page.getByLabel('CSV file').setInputFiles(MIXED);
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByText('12 ready · 3 will not import · 0 already imported')).toBeVisible();
  await shot(
    page,
    'Import: preview first',
    'A synthetic CSV of earlier activity is previewed before anything is saved: 12 rows are ready and 3 are refused, each with its reason.',
  );
  await page.getByRole('button', { name: 'Import 12 selected rows' }).click();
  await expect(page.getByRole('status')).toContainText('Imported 12 rows.');
  await page.goto('/ledger');
  await expect(page.getByRole('link', { name: 'Platform Engineer' }).first()).toBeVisible();
  await shot(
    page,
    'History: employment',
    'The employment history: the recorded application and interview, and the imported Acorn Example application. No commercial items appear here.',
  );
  await page.getByRole('button', { name: 'Commercial' }).click();
  await expect(page.getByRole('link', { name: 'Spreadsheet cleanup' }).first()).toBeVisible();
  await shot(
    page,
    'History: commercial',
    'The commercial history is a separate view: proposals, deliverables and services, none of which are counted as job search.',
  );

  // 4. Freeze an employment history for a period.
  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Employment history' })).toBeVisible();
  await page.getByLabel('From').fill('2026-12-13');
  await page.getByLabel('To (inclusive)').fill('2026-12-19');
  await page.getByRole('button', { name: 'Prepare report' }).click();
  await expect(
    page.getByRole('heading', { name: /Employment history: Sun, Dec 13, 2026/ }),
  ).toBeVisible();
  await expect(page.getByText(/COMMERCIAL_ONLY|Maple Example|Spreadsheet cleanup/)).toHaveCount(0);
  const reportUrl = page.url();
  await shot(
    page,
    'Reports: employment history',
    'A frozen employment report for Dec 13–19, revision 1. Each row links back to its record. Commercial activity is never included.',
  );

  // 5. Export: PDF by default, plus CSV and a ZIP with the one chosen receipt.
  await expect(page.getByText(/Will save: PDF\./)).toBeVisible();
  await page.getByRole('button', { name: 'Save export' }).click();
  await expect(page.getByRole('status')).toContainText('Saved 1 file.');
  const pdf = await download(page, /\.pdf$/);
  await page.getByRole('checkbox', { name: 'CSV' }).check();
  await page.getByRole('checkbox', { name: 'Bundle in a ZIP' }).check();
  await page
    .getByRole('checkbox', { name: /for Willow Example/ })
    .first()
    .check();
  await expect(page.getByText(/in one ZIP with 1 evidence file\./)).toBeVisible();
  await page.getByRole('button', { name: 'Save export' }).click();
  await expect(page.getByRole('link', { name: /\.zip$/ })).toBeVisible();
  const zip = await download(page, /\.zip$/);
  await shot(
    page,
    'Export',
    'Exports are saved with the report: a PDF by default, then a ZIP bundling the PDF, CSV and the one receipt picked. Tracking parameters are stripped from addresses.',
    [pdf, zip],
  );

  // 6. The weekly log: nothing preselected, chosen by hand.
  await page.goto('/reports/weekly?week=2026-12-13');
  // The number of searches you were told to make: entered by you, never looked up.
  await page.getByText('Weekly requirement you were given (optional)').click();
  await page.getByLabel('Requirement', { exact: true }).selectOption('value');
  await page.getByLabel('Number per week').fill('3');
  await page.getByLabel('From the week of (Sunday)').fill('2026-12-13');
  await page.getByRole('button', { name: 'Save requirement' }).click();
  await expect(page.getByText(/3 per week/).first()).toBeVisible();
  const willow = page
    .getByRole('checkbox', { name: /Include Application: Willow Example/ })
    .first();
  await expect(willow).not.toBeChecked();
  await willow.check();
  await page
    .getByRole('checkbox', { name: /Include Interview: Willow Example/ })
    .first()
    .check();
  await expect(page.getByText(/Selected: 2/)).toBeVisible();
  await page.getByLabel('Your name, as the log prints it').fill('Sample Person');
  await shot(
    page,
    'Weekly log: you choose',
    'The weekly work-search log starts with nothing selected. Each action is ticked by hand, and the log never claims a week meets any requirement.',
  );
  await page.getByRole('button', { name: "Prepare this week's log" }).click();
  await expect(page.getByRole('heading', { name: /Weekly work-search log: / })).toBeVisible();
  // Complete: the requirement is known and both actions carry the posting address.
  await expect(page.getByRole('list', { name: 'Warnings' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save export' }).click();
  await expect(page.getByRole('status')).toContainText(/Saved \d+ files?\./);
  const weeklyPdf = await download(page, /\.pdf$/);
  await shot(
    page,
    'Weekly log: prepared',
    'The prepared log lists only the two selected actions, in the fields such logs usually ask for, beside the number you entered. The claimant ID is always left blank.',
    [weeklyPdf],
  );

  // 7. Correct a record: the frozen report keeps revision 1 and offers revision 2.
  await page.goto(applicationUrl);
  await expect(page.getByRole('heading', { name: 'Application: Platform Engineer' })).toBeVisible();
  await page.getByRole('button', { name: 'Correct this activity…' }).click();
  await page.getByLabel('Date', { exact: true }).fill('2026-12-16');
  await page
    .getByLabel('Reason for the correction (required)')
    .fill('Submitted a day later than first noted');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText('Correction saved')).toBeVisible();
  await shot(
    page,
    'Correct with a reason',
    'Corrections never overwrite: the record keeps both versions and the reason given.',
  );
  await page.goto(reportUrl);
  await expect(page.getByText(/Records changed after this report was frozen/)).toBeVisible();
  await page.getByRole('button', { name: 'Prepare revision 2' }).click();
  await expect(page.getByText(/Revision 2 of 2/)).toBeVisible();
  await expect(page.getByText('Wed, Dec 16, 2026').first()).toBeVisible();
  await expect(page.getByText('Thu, Dec 17, 2026').first()).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Revisions' })).toBeVisible();
  await shot(
    page,
    'Revision 2',
    'The frozen report flagged the change. Revision 2 reflects the correction; revision 1 and its saved files stay exactly as they were.',
  );

  // 8. The commercial report is separate and private.
  await page.goto('/reports');
  await page.getByRole('link', { name: 'Commercial (private)' }).click();
  await expect(page.getByRole('heading', { name: 'Commercial history (private)' })).toBeVisible();
  await page.getByLabel('From').fill('2026-12-13');
  await page.getByLabel('To (inclusive)').fill('2026-12-19');
  await page.getByRole('button', { name: 'Prepare report' }).click();
  await expect(
    page.getByRole('heading', { name: /Commercial history \(private\): / }),
  ).toBeVisible();
  await expect(page.getByText(/Willow Example|Support role/)).toHaveCount(0);
  await shot(
    page,
    'Commercial history (private)',
    'Commercial activity has its own report and exports. No employment activity appears in it, and amounts are shown only when asked for.',
  );
  await page.getByRole('link', { name: 'Saved exports' }).click();
  await shot(page, 'Saved reports', 'Every frozen report and revision, with its saved files.');

  // 9. A reminder on the home page.
  await page.goto('/');
  await page.getByText('Add a reminder').click();
  await page.getByLabel('What', { exact: true }).fill('Prepare last week’s log');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Reminders' })).toContainText(
    'Prepare last week’s log',
  );
  await shot(
    page,
    'Home: this week and reminders',
    'The home page shows each week’s selection and the reminders you add. Dates are only what you enter; nothing is looked up.',
  );

  copyFileSync(join(OUT, 'steps.json'), join(OUT, 'steps.done.json'));
  done();
});
