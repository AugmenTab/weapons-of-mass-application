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

/** The page marks the refusal invalid when it is chosen, natively or with ARIA only. */
const rejecting = (question: string, how: 'native' | 'aria' | 'aria-group') =>
  `${question}<script>
    const all = [...document.querySelectorAll('#q, [name=q]')];
    const refuse = () => {
      const target = all.find((e) => e.checked) || all[0];
      if (${JSON.stringify(how)} === 'native') target.setCustomValidity('Rejected');
      else if (${JSON.stringify(how)} === 'aria') target.setAttribute('aria-invalid', 'true');
      else (target.closest('fieldset') || target.parentElement).setAttribute('aria-invalid', 'true');
    };
    all.forEach((e) => {
      e.addEventListener('change', refuse);
      if (e.getAttribute('role') === 'combobox') e.addEventListener('blur', refuse);
    });
  </script>`;
/** Female is already chosen when the page loads. */
const presetSelect = (label: string, options: string[], attrs = '') =>
  select(label, options, attrs).replace('<option value="v0">', '<option value="v0" selected>');
const checkboxes = (label: string, options: string[]) =>
  radio(label, options).replaceAll('type="radio"', 'type="checkbox"');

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

describe.each(['Sex', 'Sex assigned at birth'])('"%s" outside an EEO section', (label) => {
  const options = ['Female', 'Male'];
  it('is never answered: a supplied value is not written, a refusal is', async () => {
    expect(await write(select(label, options), 'Female')).toEqual({ entered: '', why: null });
    expect(await write(select(label, options, 'required'), 'Female')).toEqual({
      entered: '',
      why: stopped('disclosure-required'),
    });
    expect(await write(select(label, [...options, REFUSAL]), REFUSAL)).toEqual({
      entered: REFUSAL,
      why: null,
    });
    expect(await write(text(label), 'Female')).toEqual({ entered: '', why: null });
  }, 30_000);

  it('a preset answer stops the page layer with no value supplied', async () => {
    for (const attrs of ['', 'required']) {
      expect((await write(presetSelect(label, options, attrs), undefined)).why).toEqual(
        stopped('would-disclose'),
      );
    }
  }, 30_000);
});

describe('a choice whose refusal the page marks invalid', () => {
  const WIDGETS = [
    ['select', select('Gender', ['Male', REFUSAL], 'required')],
    ['radio', radio('Gender', ['Male', REFUSAL], 'required')],
    ['combobox', combobox('Gender', ['Male', REFUSAL], 'required')],
  ] as const;
  it.each(WIDGETS)(
    '%s: accepted when valid, stopped when rejected',
    async (_kind, question) => {
      expect(await write(question, REFUSAL)).toEqual({ entered: REFUSAL, why: null });
      for (const how of ['native', 'aria', 'aria-group'] as const) {
        expect((await write(rejecting(question, how), REFUSAL)).why, how).toEqual(
          stopped('refusal-not-accepted'),
        );
      }
    },
    60_000,
  );

  it('checkbox group: an unticked box beside the refusal is not a rejection', async () => {
    const group = checkboxes('Gender', ['Male', REFUSAL]);
    const required = group.replace('value="v0"', 'value="v0" required');
    expect((await write(required, REFUSAL)).why).toBeNull();
    for (const how of ['native', 'aria', 'aria-group'] as const) {
      expect((await write(rejecting(group, how), REFUSAL)).why, how).toEqual(
        stopped('refusal-not-accepted'),
      );
    }
  }, 60_000);

  it('a control with no wrapper of its own is checked itself', async () => {
    const bare = select('Gender', ['Male', REFUSAL]).replace(/^<div>|<\/div>$/g, '');
    expect((await write(bare, REFUSAL)).why).toBeNull();
    for (const how of ['native', 'aria'] as const) {
      expect((await write(rejecting(bare, how), REFUSAL)).why, how).toEqual(
        stopped('refusal-not-accepted'),
      );
    }
  }, 30_000);

  it('an error on another question or a shared section is not taken for a rejection', async () => {
    const shared = `<section aria-invalid="true">${select('Gender', ['Male', REFUSAL])}
      <div><label for="z">Nickname</label><input id="z" aria-invalid="true"></div></section>`;
    expect((await write(shared, REFUSAL)).why).toBeNull();
  });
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
    ['optional sex', select('Sex', ['Female', 'Male']), { skipped: 'self-identification' }],
    [
      'required sex with a refusal',
      select('Sex assigned at birth', ['Female', 'Male', REFUSAL], 'required'),
      REFUSAL,
    ],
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
    [
      'required preset sex',
      presetSelect('Sex assigned at birth', ['Female', 'Male'], 'required'),
      'no-refusal-option',
    ],
    [
      'optional preset sex',
      presetSelect('Sex assigned at birth', ['Female', 'Male']),
      'would-disclose',
    ],
    [
      'select rejecting natively',
      rejecting(select('Gender', ['Male', REFUSAL], 'required'), 'native'),
      'refusal-not-accepted',
    ],
    [
      'select rejecting with ARIA only',
      rejecting(select('Gender', ['Male', REFUSAL], 'required'), 'aria'),
      'refusal-not-accepted',
    ],
  ])(
    '%s: closed at once with the reason, never submitted',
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
