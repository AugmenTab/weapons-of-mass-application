import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { evidence, guardEgress, selectWords, signIn } from './support';

// Runs last, on the profile the walk before it approved. Everything here is made up.
const REJECT = `Widget Platform Engineer
Company: Juniper Example
You write every VueKit screen by hand, without an assistant.
We make paper and have a nice garden.`;
const FITS = `Internal Tools Engineer
Company: Juniper Example
Fully remote. Ohio residents are eligible.
Base salary up to $180,000 per year.
We make paper.`;

/** Counts what a person does, and times it. */
function counter(page: Page) {
  let actions = 0;
  const from = Date.now();
  const did = async (work: Promise<unknown>) => {
    actions++;
    await work;
  };
  return {
    click: (name: string | RegExp) => did(page.getByRole('button', { name, exact: true }).click()),
    pick: (label: string, v: string) =>
      did(page.getByLabel(label, { exact: true }).selectOption(v)),
    fill: (label: string, v: string) => did(page.getByLabel(label, { exact: true }).fill(v)),
    check: (label: string) => did(page.getByLabel(label).check()),
    select: (words: string) => did(selectWords(page, words)),
    done: () => ({ actions, scripted_seconds: Math.round((Date.now() - from) / 100) / 10 }),
  };
}
type Counter = ReturnType<typeof counter>;
const measured: Record<string, ReturnType<Counter['done']>> = {};
const keep = (name: string, c: Counter) => {
  measured[name] = c.done();
  const file = evidence('04-walkthrough.json');
  if (file) writeFileSync(file, JSON.stringify(measured, null, 2));
};
async function add(page: Page, c: Counter, label: string, text: string) {
  await page.goto('/leads/new');
  await c.fill('Name for your list', label);
  await c.pick('Who published it', 'self_hiring_employer');
  await c.fill('Full text', text);
  await c.click('Save lead');
  await expect(page.getByLabel('Posting text')).toBeVisible();
}
const shot = (page: Page, name: string) =>
  page.screenshot({ path: evidence(name), fullPage: true });

test('04-A: one checked exclusion rejects a listing nobody finished reading', async ({ page }) => {
  const done = guardEgress(page);
  await signIn(page);
  const c = counter(page);
  await add(page, c, 'Synthetic hand-coding job', REJECT);
  await c.select('Company: Juniper Example');
  await c.click('Record a fact');
  await c.pick('Fact', 'party');
  await c.fill('Name, as written', 'Juniper Example');
  await c.click('Keep fact');
  await c.select('You write every VueKit screen by hand');
  await shot(page, '04r-1-selection.png');
  await c.click('Record a fact');
  await c.pick('Fact', 'technology');
  await c.fill('Technology', 'VueKit');
  await c.pick('What is asked of you', 'hand_coding');
  await c.click('Keep fact');
  await c.check('I checked these facts against the text');
  await c.click('Save and evaluate');
  const panel = page.getByRole('region', { name: 'Evaluation 1', exact: true });
  await expect(panel.getByRole('heading', { level: 3 })).toHaveText('Reject');
  keep('reject', c);

  // Opened again later: the reason, and what nobody read.
  await page.goto('/leads');
  await page.getByRole('link', { name: 'Synthetic hand-coding job' }).click();
  await expect(panel.getByRole('heading', { level: 3 })).toHaveText('Reject');
  await expect(panel.getByText('“You write every VueKit screen by hand”').first()).toBeVisible();
  await expect(panel.getByText(/Some passages were not read/)).toBeVisible();
  await shot(page, '04r-5-rejected.png');
  done();
});

test('04-A: a prepared draft is compared, a broken one changes nothing, and the job is cleared only when all of it is read', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  const c = counter(page);
  await add(page, c, 'Synthetic fitting job', FITS);
  await c.select('Company: Juniper Example');
  await c.click('Record a fact');
  await c.pick('Fact', 'party');
  await c.fill('Name, as written', 'Juniper Example');
  await c.click('Keep fact');

  // Not part of the count: a draft that quotes something the posting does not say.
  const wrong = {
    facts: [
      { quote: 'Fully onsite.', fact: { kind: 'title', where: 'role', seniority: 'unstated' } },
    ],
    alternatives: [],
  };
  await page.getByText('Import a draft', { exact: true }).click();
  await page.getByLabel('Draft', { exact: true }).fill(JSON.stringify(wrong));
  await page.getByRole('button', { name: 'Check draft' }).click();
  await expect(page.getByRole('alert')).toContainText('Nothing was imported');
  await expect(page.getByRole('region', { name: 'Recorded facts' })).toContainText(
    'Juniper Example',
  );
  await shot(page, '04r-4-failed-import.png');

  const draft = {
    facts: [
      {
        quote: 'Internal Tools Engineer',
        fact: { kind: 'title', where: 'role', seniority: 'unstated' },
      },
      {
        quote: 'Company: Juniper Example',
        fact: { kind: 'party', role: 'employer', name: 'Juniper Example' },
      },
      {
        quote: 'Fully remote. Ohio residents are eligible.',
        fact: {
          kind: 'location',
          mode: 'remote',
          residence: { rule: 'including', states: ['OH'] },
        },
      },
      {
        quote: 'Base salary up to $180,000 per year.',
        fact: {
          kind: 'pay',
          min: null,
          max: '180000',
          currency: 'USD',
          basis: 'base',
          period: 'year',
          top: 'maximum',
          location: null,
          scope: { applies: 'general' },
        },
      },
    ],
    alternatives: [],
  };
  await c.fill('Draft', JSON.stringify(draft));
  await c.click('Check draft');
  await expect(page.getByText('Already recorded')).toBeVisible();
  await shot(page, '04r-2-import.png');
  await c.click('Add 3 to the recorded facts');
  await shot(page, '04r-3-incomplete.png');

  // Saved without a check it decides nothing.
  await page.getByRole('button', { name: 'Save facts' }).click();
  await expect(page.getByText(/Saved as a draft/)).toBeVisible();
  await page.getByRole('button', { name: 'Evaluate', exact: true }).click();
  const first = page.getByRole('region', { name: 'Evaluation 1', exact: true });
  await expect(first.getByRole('heading', { level: 3 })).toHaveText('Review: look something up');

  await c.click('Go through what is left');
  await c.click(/^Set 1 passage aside/);
  await c.pick('How much of the listing is this?', 'complete');
  await c.check('I checked these facts against the text');
  await c.click('Save and evaluate');
  const panel = page.getByRole('region', { name: 'Evaluation 2', exact: true });
  await expect(panel.getByRole('heading', { level: 3 })).toHaveText(
    'Eligible, pending verification',
  );
  keep('eligible', c);
  await page.goto('/leads');
  await page.getByRole('link', { name: 'Synthetic fitting job' }).click();
  await expect(panel.getByRole('heading', { level: 3 })).toHaveText(
    'Eligible, pending verification',
  );
  await shot(page, '04r-6-eligible.png');
  done();
});

test('04-A: a draft cannot quietly turn two requirements into a choice, and an edited draft has to be checked again', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  const c = counter(page);
  await add(
    page,
    c,
    'Synthetic two-requirement job',
    'Six years of Python.\nFour years of Haskell.',
  );
  const need = (competency: string, months: number) => ({
    kind: 'requirement',
    strength: 'required',
    needs: { test: 'experience', competency, months, wording: 'at_least' },
  });
  const facts = [
    { quote: 'Six years of Python.', fact: need('Python', 72) },
    { quote: 'Four years of Haskell.', fact: need('Haskell', 48) },
  ];
  await page.getByText('Import a draft', { exact: true }).click();
  const draft = page.getByLabel('Draft', { exact: true });
  const preview = page.getByRole('region', { name: 'Claims in the draft' });
  await draft.fill(JSON.stringify({ facts, alternatives: [] }));
  await c.click('Check draft');
  await c.click('Add 2 to the recorded facts');

  await draft.fill(
    JSON.stringify({ facts, alternatives: [{ strength: 'required', facts: [0, 1] }] }),
  );
  await c.click('Check draft');
  const regroup = preview.getByRole('checkbox', { name: /Any one of these 2 is enough/ });
  await expect(regroup).not.toBeChecked();
  await expect(preview.getByText(/^By itself: /)).toHaveCount(2);
  await shot(page, '04r-7-regrouping.png');

  await draft.press('Control+End');
  await draft.press('Space');
  await expect(preview).toHaveCount(0);
  await expect(page.getByText('The draft changed. Check it again.')).toBeVisible();
  await shot(page, '04r-8-edited-draft.png');

  await c.click('Check draft');
  await regroup.check();
  await c.click('Regroup the recorded facts');
  await expect(page.getByRole('group', { name: 'Group 1', exact: true })).toContainText(
    'Any one is enough (required)',
  );
  await page.getByLabel('Group 1: how firmly it is asked').selectOption('preferred');
  await expect(page.getByRole('group', { name: 'Group 1', exact: true })).toContainText(
    'Any one is enough (preferred)',
  );
  await shot(page, '04r-9-group-strength.png');
  done();
});

test('04-A: a mistaken reason in an earlier text is opened from the evaluation and corrected', async ({
  page,
}) => {
  const done = guardEgress(page);
  await signIn(page);
  const c = counter(page);
  await add(
    page,
    c,
    'Synthetic corrected job',
    'Widget Platform Engineer\nYou write VueKit screens by hand, or let an agent do it.',
  );
  await c.select('You write VueKit screens by hand');
  await c.click('Record a fact');
  await c.pick('Fact', 'technology');
  await c.fill('Technology', 'VueKit');
  await c.pick('What is asked of you', 'hand_coding');
  await c.click('Keep fact');
  await c.check('I checked these facts against the text');
  await c.click('Save and evaluate');
  const heading = (n: number) =>
    page
      .getByRole('region', { name: `Evaluation ${n}`, exact: true })
      .getByRole('heading', { level: 3 });
  await expect(heading(1)).toHaveText('Reject');

  // A later partial copy does not say it. The reason stands and names the text it comes from.
  await page.getByText('Record another look', { exact: true }).click();
  await page.getByLabel('Newer text').fill('Widget Platform Engineer\nWe make paper.');
  await c.click('Save newer text');
  const newer = page.getByRole('group', { name: /^Facts from look 2/ });
  const older = page.getByRole('group', { name: /^Facts from look 1/ });
  await newer.getByLabel('I checked these facts against the text').check();
  await newer.getByRole('button', { name: 'Save and evaluate' }).click();
  await expect(heading(2)).toHaveText('Reject');
  const panel = page.getByRole('region', { name: 'Evaluation 2', exact: true });
  await expect(panel.getByText(/From an earlier text \(look 1/)).toBeVisible();
  await shot(page, '04r-10-earlier-reason.png');

  // Unsaved work on the newer text is still there after a visit to the older one.
  await newer.getByLabel('How much of the listing is this?').selectOption('conflicting');
  await panel.getByRole('button', { name: 'Open its facts' }).click();
  await expect(older).toBeFocused();
  await expect(newer).toBeHidden();
  await older.getByRole('button', { name: 'Change' }).click();
  await older.getByLabel('What is asked of you').selectOption('in_use');
  await older.getByRole('button', { name: 'Keep fact' }).click();
  await older.getByLabel('I checked these facts against the text').check();
  await shot(page, '04r-11-correcting.png');
  await older.getByRole('button', { name: 'Save and evaluate' }).click();
  await expect(heading(3)).toHaveText('Review: look something up');
  await page.getByLabel('Text to read').selectOption({ index: 0 });
  await expect(newer.getByLabel('How much of the listing is this?')).toHaveValue('conflicting');

  // The evaluation from before still says what it said, and computes to it.
  await page.getByLabel('Compare with').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Compute evaluation 2 again' }).click();
  await expect(page.getByText('Evaluation 2 gives the same result')).toBeVisible();
  await expect(heading(2)).toHaveText('Reject');
  await shot(page, '04r-12-corrected.png');
  done();
});
