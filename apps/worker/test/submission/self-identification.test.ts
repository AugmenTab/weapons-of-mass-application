import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activity, getApplication } from '@wma/db';
import { VendorAdapter } from '../../src/submission/adapters/common';
import { resolveAnswers } from '../../src/submission/answers';
import type { BrowserLike } from '../../src/submission/deps';
import { SubmissionFailure } from '../../src/submission/failure';
import { runSubmission } from '../../src/submission/job';
import type { FieldValues, FormAdapter } from '../../src/submission/types';
import {
  approveProfile,
  makeDeps,
  seedApplication,
  setupSubmissionEnv,
  type SubmissionEnv,
} from './support';

const MIXED = 'she/her, prefer not to share publicly';
const REFUSAL = 'Prefer not to say';

const adapter = new VendorAdapter({
  ats: 'greenhouse',
  hosts: /^never\.example$/,
  confirmation: { selector: '#done' },
  account: null,
});

const text = (label: string, attrs = '') =>
  `<div><label for="q">${label}</label><input id="q" type="text" ${attrs}></div>`;
const select = (label: string, options: string[], attrs = '') =>
  `<div><label for="q">${label}</label><select id="q" ${attrs}><option value="">Select...</option>${options
    .map((o, i) => `<option value="v${i}">${o}</option>`)
    .join('')}</select></div>`;
const radio = (label: string, options: string[], attrs = '', checked = -1) =>
  `<fieldset><legend>${label}</legend>${options
    .map(
      (o, i) =>
        `<label><input type="radio" name="q" value="v${i}" ${attrs} ${i === checked ? 'checked' : ''}>${o}</label>`,
    )
    .join('')}</fieldset>`;
/** Options appear on click; typing filters them. */
const combobox = (label: string, options: string[], attrs = '') =>
  `<div><label for="q">${label}</label><input id="q" type="text" role="combobox" aria-haspopup="listbox" aria-expanded="false" ${attrs}></div>
  <script>
    const input = document.getElementById('q');
    const show = () => {
      document.querySelectorAll('[role=listbox]').forEach((e) => e.remove());
      const menu = document.createElement('div');
      menu.setAttribute('role', 'listbox');
      for (const t of ${JSON.stringify(options)}.filter((o) => o.toLowerCase().includes(input.value.toLowerCase()))) {
        const o = document.createElement('div');
        o.setAttribute('role', 'option');
        o.textContent = t;
        o.onclick = () => { input.value = t; menu.remove(); };
        menu.appendChild(o);
      }
      document.body.appendChild(menu);
    };
    input.onclick = show;
    input.oninput = show;
  </script>`;
/** A form that marks anything but a pronoun pair invalid when the field is left. */
const REJECTS = `${text('Preferred pronouns', 'required')}
  <script>
    const q = document.getElementById('q');
    q.onblur = () => q.setAttribute('aria-invalid', String(!/^\\w+\\/\\w+$/.test(q.value)));
  </script>`;

const formUrl = (question: string) =>
  `data:text/html,${encodeURIComponent(`<!doctype html><title>Synthetic form</title><body>
  <form id="app" onsubmit="event.preventDefault(); this.remove(); document.body.innerHTML = '<p id=done>Thank you for applying</p>'">
    <div><label for="name">Full name</label><input id="name" type="text" required></div>
    ${question}
    <button type="submit">Submit application</button>
  </form></body>`)}`;

let browser: Browser;
let env: SubmissionEnv;
beforeAll(async () => {
  [browser, env] = await Promise.all([chromium.launch(), setupSubmissionEnv()]);
});
afterAll(async () => {
  await browser?.close();
  await env?.cleanup();
});

async function withForm<T>(question: string, fn: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await adapter.load(page, formUrl(question));
    return await fn(page);
  } finally {
    await context.close();
  }
}

/** Fills the page directly, as if the steps before it had let `value` through. */
const write = (question: string, value: FieldValues[string] | undefined) =>
  withForm(question, async (page) => {
    const field = (await adapter.fields(page)).find((f) => f.id !== 'name')!;
    expect(field.classification).toBe('self-identification');
    const error = await adapter
      .fill(page, { name: 'Mara Quill', ...(value === undefined ? {} : { [field.id]: value }) })
      .then(
        () => null,
        (e: unknown) => e as SubmissionFailure,
      );
    const entered = await page.evaluate(`(() => {
      const on = document.querySelector('input[type=radio]:checked');
      if (on) return on.parentElement.textContent;
      const q = document.getElementById('q');
      if (!q) return '';
      return q.tagName === 'SELECT' ? (q.value ? q.selectedOptions[0].textContent : '') : q.value;
    })()`);
    return { entered, why: error ? { reason: error.reason, why: error.detail.why } : null };
  });
const stopped = (why: string) => ({ reason: 'self-identification-required', why });

describe('the page writes only a refusal the form itself offers', () => {
  it.each([MIXED, 'she/her', REFUSAL])('optional pronouns text stays blank: %s', async (value) => {
    expect(await write(text('Preferred pronouns'), value)).toEqual({ entered: '', why: null });
  });

  it('required pronouns text takes exactly the refusal, and nothing else', async () => {
    const q = text('Preferred pronouns', 'required');
    expect(await write(q, REFUSAL)).toEqual({ entered: REFUSAL, why: null });
    for (const value of [MIXED, 'she/her', 'I prefer not to say', undefined]) {
      expect(await write(q, value)).toEqual({ entered: '', why: stopped('disclosure-required') });
    }
  }, 30_000);

  it('other required demographic text is never written, not even a refusal', async () => {
    expect(await write(text('Race', 'required'), REFUSAL)).toEqual({
      entered: '',
      why: stopped('disclosure-required'),
    });
  });

  it.each([
    ['select', select],
    ['radio', radio],
    ['combobox', combobox],
  ])(
    '%s: a refusal is matched whole, a mixed option never',
    async (_kind, make) => {
      const label = 'Preferred pronouns';
      expect(await write(make(label, ['she/her', MIXED, REFUSAL]), REFUSAL)).toEqual({
        entered: REFUSAL,
        why: null,
      });
      expect(await write(make(label, ['she/her', MIXED, REFUSAL]), MIXED)).toEqual({
        entered: '',
        why: null,
      });
      // "Prefer not to say" is a prefix of a disclosing option here: a fuzzy match would take it.
      const trap = ['she/her', `${REFUSAL} publicly: she/her`];
      expect(await write(make(label, trap), REFUSAL)).toEqual({ entered: '', why: null });
      expect(await write(make(label, trap, 'required'), REFUSAL)).toEqual({
        entered: '',
        why: stopped('refusal-not-accepted'),
      });
    },
    60_000,
  );

  it("select: an option is known by its text, not by a value attribute that says 'refusal'", async () => {
    const q = select('Gender', ['Male', 'Woman']).replace('value="v1"', `value="${REFUSAL}"`);
    expect(await write(q, REFUSAL)).toEqual({ entered: '', why: null });
  });

  it('a disclosure the page had already chosen stops the application', async () => {
    const preset = radio('Gender', ['Male', 'Female'], '', 0);
    expect((await write(preset, undefined)).why).toEqual(stopped('would-disclose'));
    const refusable = radio('Gender', ['Male', 'Female', REFUSAL], '', 0);
    expect(await write(refusable, REFUSAL)).toEqual({ entered: REFUSAL, why: null });
  }, 30_000);

  it('a field that rejects the refusal stops the application', async () => {
    expect((await write(REJECTS, REFUSAL)).why).toEqual(stopped('refusal-not-accepted'));
    const pattern = text('Preferred pronouns', 'required pattern="[a-z]+/[a-z]+"');
    expect((await write(pattern, REFUSAL)).why).toEqual(stopped('refusal-not-accepted'));
  }, 30_000);
});

/** One attempt through the real job, resolver, plan, adapter and browser. */
async function apply(question: string, overrule?: string) {
  const t = await env.makeTenant();
  await approveProfile(t);
  const s = await seedApplication(t);
  let submits = 0;
  const deps = makeDeps(env.db, {});
  deps.launchBrowser = async () => ({ newContext: () => browser.newContext() }) as BrowserLike;
  deps.selectAdapter = () =>
    new Proxy(adapter as FormAdapter, {
      get(target, prop) {
        if (prop === 'load') return (page: never) => target.load(page, formUrl(question));
        if (prop === 'submit') {
          return (page: never) => {
            submits++;
            return target.submit(page);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  deps.resolveAnswers = async (ctx, fields) =>
    (await resolveAnswers(ctx, fields)).map((r) =>
      overrule !== undefined && r.question !== 'Full name'
        ? {
            fieldId: r.fieldId,
            question: r.question,
            status: 'filled' as const,
            value: overrule,
            source: 'generated' as const,
          }
        : r,
    );
  const out = await runSubmission(deps, env.db, {
    tenantId: t.id,
    userId: t.userId,
    applicationId: s.application.id,
  });
  const row = await getApplication(t.handle, s.application.id);
  const log = await activity.listByApplication(t.handle, s.application.id);
  return { out, row: row!, log, submits };
}

describe('through the whole job', () => {
  it.each([
    ['optional text', text('Preferred pronouns'), { skipped: 'self-identification' }],
    ['required pronouns text', text('Preferred pronouns', 'required'), REFUSAL],
    ['optional choice with a refusal', select('Gender', ['Male', REFUSAL]), REFUSAL],
    ['required choice with a refusal', select('Gender', ['Male', REFUSAL], 'required'), REFUSAL],
    [
      'optional choice without a refusal',
      select('Gender', ['Male', 'Female']),
      { skipped: 'self-identification' },
    ],
  ])(
    '%s is submitted without a disclosure',
    async (_name, question, recorded) => {
      const { out, row, submits } = await apply(question);
      expect(out.outcome).toBe('applied');
      expect(submits).toBe(1);
      expect(
        Object.entries(row.formAnswers as object).find(([k]) => k !== 'Full name')?.[1],
      ).toEqual(recorded);
    },
    60_000,
  );

  it.each([
    [
      'choice without a refusal',
      select('Gender', ['Male', 'Female'], 'required'),
      'no-refusal-option',
    ],
    ['mixed option only', select('Pronouns', ['he/him', MIXED], 'required'), 'no-refusal-option'],
    ['demographic text', text('Race', 'required'), 'disclosure-required'],
    ['belief', text('What are your political views?', 'required'), 'disclosure-required'],
    ['a field that rejects the refusal', REJECTS, 'refusal-not-accepted'],
  ])(
    'required %s: closed at once with the reason, never submitted',
    async (_name, question, why) => {
      const { out, row, log, submits } = await apply(question);
      expect(out).toEqual({ outcome: 'closed', reason: 'self-identification-required' });
      expect(row).toMatchObject({
        status: 'closed',
        closedReason: 'self-identification-required',
        pendingReason: 'self-identification-required',
        attemptCount: 1,
      });
      expect(log.find((e) => e.action === 'self-identification-required')?.detail).toMatchObject({
        field: expect.any(String),
        why,
      });
      expect(submits).toBe(0);
      expect(log.map((e) => e.action)).not.toContain('submitting');
    },
    60_000,
  );

  it('an answer forced in by the resolver is not submitted or recorded', async () => {
    const { out, row, submits } = await apply(text('Preferred pronouns'), MIXED);
    expect(out.outcome).toBe('applied');
    expect(submits).toBe(1);
    expect(JSON.stringify(row.formAnswers)).not.toContain('she/her');
  }, 60_000);
});
