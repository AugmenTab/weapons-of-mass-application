import { describe, expect, it, vi } from 'vitest';
import {
  boardLine,
  jobLinkOn,
  linksTo,
  pageReader,
  pageText as readPage,
  pageWords,
  readFormText,
} from '../../src/personal/pages';
import { standsAlone } from '../../src/personal/judge';

const pageText = (html: string) => readPage(html)!;
const wordsOf = (html: string) => pageWords(pageText(html))!;
const PAGE = 'https://hazel.example/careers';
function reader(answer: () => Response, over: { stopped?: boolean } = {}) {
  const send = vi.fn(async () => answer());
  const r = pageReader({
    fetch: send as unknown as typeof fetch,
    now: () => new Date('2026-12-21T14:30:00Z'),
    stopped: () => over.stopped ?? false,
    hosts: new Set(['hazel.example']),
  });
  return { send, read: (url: string, spend = async () => true) => r.read(url, spend) };
}
const page = (body: string, type = 'text/html') =>
  new Response(body, { headers: { 'content-type': type } });

describe('reading one page', () => {
  it.each([
    'https://evil.example/',
    'https://hazel.example.evil.example/careers',
    'http://hazel.example/careers',
    'https://hazel.example:8443/careers',
    'https://user:pass@hazel.example/careers',
    // A form host serves the form of a posting, and nothing else.
    'https://jobs.lever.co/hazel',
    'https://boards.greenhouse.io/users/sign_in',
  ])('asks nobody for %s', async (url) => {
    const r = reader(() => page('x'));
    expect(await r.read(url)).toEqual({ ok: false, outcome: 'blocked' });
    expect(r.send).not.toHaveBeenCalled();
  });
  it('asks nobody when stopped or out of requests', async () => {
    const stopped = reader(() => page('x'), { stopped: true });
    expect(await stopped.read(PAGE)).toMatchObject({ ok: false });
    const spent = reader(() => page('x'));
    expect(await spent.read(PAGE, async () => false)).toMatchObject({ ok: false });
    expect(stopped.send.mock.calls.length + spent.send.mock.calls.length).toBe(0);
  });
  it.each<[string, () => Response, string]>([
    [
      'a redirect',
      () => new Response(null, { status: 302, headers: { location: PAGE } }),
      'blocked',
    ],
    ['a refusal', () => new Response('no', { status: 403 }), 'blocked'],
    ['a file', () => page('%PDF', 'application/pdf'), 'blocked'],
    ['too much', () => page('x'.repeat(2 * 1024 * 1024 + 1)), 'blocked'],
    ['gone', () => new Response('', { status: 404 }), 'not_found'],
    ['down', () => new Response('', { status: 503 }), 'unavailable'],
  ])('keeps nothing of %s', async (_n, answer, outcome) => {
    expect(await reader(answer).read(PAGE)).toEqual({ ok: false, outcome });
  });
});

describe('what a Greenhouse form asks for', () => {
  const FORM = 'https://boards.greenhouse.io/embed/job_app?for=hazel&token=7';
  const q = (name: string, type = 'input_text', required = true) => ({
    required,
    label: 'x',
    fields: [{ name, type }],
  });
  const usual = [q('first_name'), q('last_name'), q('email')];
  const ask = async (answer: object) => {
    const r = reader(() => page(JSON.stringify(answer), 'application/json'));
    const got = await r.read(FORM);
    if (!got.ok) return got.outcome;
    return readFormText(got.text)!.items.map((i) => `${i.what} ${i.obligation}`);
  };
  it('reads it through the public interface, for this posting', async () => {
    const r = reader(() => page(JSON.stringify({ id: 7, questions: usual }), 'application/json'));
    const got = await r.read(FORM);
    expect(r.send.mock.calls[0]).toMatchObject([
      'https://boards-api.greenhouse.io/v1/boards/hazel/jobs/7?questions=true',
      { redirect: 'manual' },
    ]);
    expect((got as { text: string }).text).toContain(': 3 fields, 3 required.');
    expect(await ask({ questions: usual })).toEqual([]);
    expect(await ask({ id: 8, questions: usual })).toBe('blocked');
    expect(await ask({ id: '7', questions: usual })).toEqual([]);
  });
  const either = (a: string, b: string, type = 'textarea') => ({
    required: true,
    fields: [
      { name: a, type: 'input_file' },
      { name: b, type },
    ],
  });
  it.each<[string, object, string[]]>([
    ['a file', q('resume', 'input_file'), ['attachment required']],
    ['a file or text, as documented', either('resume', 'resume_text'), ['attachment required']],
    [
      'a letter as a file or text',
      either('cover_letter', 'cover_letter_text'),
      ['attachment required'],
    ],
    [
      'a file and a kind nobody described',
      either('resume', 'resume_text', 'video'),
      ['attachment required', 'other unclear'],
    ],
    [
      'two files',
      either('resume', 'resume_text', 'input_file'),
      ['attachment required', 'attachment unclear'],
    ],
    [
      'a file and the text of another',
      either('resume', 'cover_letter_text'),
      ['attachment required', 'essay unclear'],
    ],
    [
      'an exercise that does not say whether it is required',
      { fields: [{ name: 'exercise', type: 'textarea' }] },
      ['essay unclear'],
    ],
    [
      'one that says so with nothing',
      { required: null, fields: [{ name: 'exercise', type: 'textarea' }] },
      ['essay unclear'],
    ],
    [
      'a file that does not say it',
      { fields: [{ name: 'resume', type: 'input_file' }] },
      ['attachment unclear'],
    ],
    [
      'a phone number that does not say it',
      { fields: [{ name: 'phone', type: 'input_text' }] },
      [],
    ],
    ['something required out of sight', q('exercise', 'input_hidden'), ['other unclear']],
    [
      'a file and another text',
      either('resume', 'exercise'),
      ['attachment required', 'essay unclear'],
    ],
    ['a short text', q('question_1'), ['other unclear']],
    ['a choice', q('question_2', 'multi_value_single_select'), ['other required']],
    ['an exercise', q('question_3', 'textarea'), ['essay unclear']],
    ['a kind nobody described', q('question_4', 'video'), ['other unclear']],
    ['a usual name of such a kind', q('phone', 'video'), ['other unclear']],
    ['an exercise that may be left out', q('question_3', 'textarea', false), []],
    [
      'an exercise behind another field',
      {
        required: true,
        fields: [
          { name: 'email', type: 'input_text' },
          { name: 'exercise', type: 'textarea' },
        ],
      },
      ['essay unclear'],
    ],
  ])('%s', async (_n, question, items) =>
    expect(await ask({ questions: [...usual, question] })).toEqual(items),
  );
  it.each<[string, object, string[]]>([
    ['location', { location_questions: [q('location'), q('latitude', 'input_hidden')] }, []],
    [
      'a question about the location',
      { location_questions: [q('why', 'textarea')] },
      ['essay unclear'],
    ],
    [
      'compliance',
      { compliance: [{ questions: [q('proof', 'input_file')] }] },
      ['attachment unclear'],
    ],
    [
      'demographic questions',
      { demographic_questions: { questions: [{ required: true, type: 'video' }] } },
      ['other unclear'],
    ],
    ['consent', { data_compliance: [{ requires_consent: true }] }, ['other unclear']],
    [
      'consent of another name',
      { data_compliance: [{ requires_consent: false, requires_retention_consent: true }] },
      ['other unclear'],
    ],
    ['consent that is not stated', { data_compliance: [{ type: 'gdpr' }] }, ['other unclear']],
    ['no consent', { data_compliance: [{ requires_consent: false }] }, []],
    [
      'a question about you that does not say it',
      { demographic_questions: { questions: [{ type: 'multi_value_single_select' }] } },
      ['other unclear'],
    ],
  ])('counts %s', async (_n, more, items) =>
    expect(await ask({ questions: usual, ...more })).toEqual(items),
  );
  it.each<[string, object]>([
    ['no questions', {}],
    ['an empty list', { questions: [] }],
    ['no email', { questions: [q('first_name')] }],
    [
      'an email that is not stated as required',
      { questions: [{ fields: [{ name: 'email', type: 'input_text' }] }] },
    ],
    ['a question without a field', { questions: [...usual, { required: true, fields: [] }] }],
    [
      'a question without a kind',
      { questions: [...usual, { required: true, fields: [{ name: 'x' }] }] },
    ],
    ['a mark that is none', { questions: [...usual, { ...q('x'), required: 'yes' }] }],
    ['a part of another shape', { questions: usual, compliance: 'none' }],
  ])('is not read with %s', async (_n, answer) => expect(await ask(answer)).toBe('blocked'));
});

describe('what a Lever form asks for', () => {
  const usual =
    '<input type="hidden" name="account"><input name="name" required><input type="email" name="email" required>';
  const ask = async (html: string) => {
    const got = await reader(() => page(html)).read('https://jobs.lever.co/hazel/7/apply');
    if (!got.ok) return got.outcome;
    return readFormText(got.text)!.items.map((i) => `${i.what} ${i.obligation}`);
  };
  const essay = '<textarea name="cards[1]" required></textarea>';
  it.each<[string, string, string[]]>([
    ['the usual', `<form>${usual}</form>`, []],
    [
      'a search form first',
      `<form><input name="q"></form><form>${usual}${essay}</form>`,
      ['essay unclear'],
    ],
    [
      'a field without a name',
      `<form>${usual}<textarea required></textarea></form>`,
      ['essay unclear'],
    ],
    [
      'another way to require',
      `<form>${usual}<textarea name="c" aria-required="true"></textarea></form>`,
      ['essay unclear'],
    ],
    [
      'buttons of one question',
      `<form>${usual}<input type="radio" name="r" required><input type="radio" name="r"></form>`,
      ['other required'],
    ],
    [
      'a mark without its field',
      `<form>${usual}<b>*</b><b>*</b><b>✱</b></form>`,
      ['other unclear'],
    ],
    [
      'a sign in a quoted attribute',
      `<form>${usual}<textarea name="exercise" placeholder="Explain x > y" required></textarea></form>`,
      ['essay unclear'],
    ],
    [
      'a mark beside a field that does not say it',
      `<form>${usual}<label>Exercise <b>*</b></label><textarea name="exercise"></textarea></form>`,
      ['other unclear'],
    ],
    ...[
      '<label>Exercise <b>*</b><textarea name="e"></textarea></label>',
      '<label for="e">Exercise*</label><textarea name="e" id="e"></textarea>',
      '<div><label>Exercise (required)</label><div><textarea name="e"></textarea></div></div>',
      '<p id="t">Exercise ✱</p><textarea name="e" aria-labelledby="x t"></textarea>',
      '<div class="question required"><textarea name="e"></textarea></div>',
      '<div data-required="true"><textarea name="e"></textarea></div>',
      '<textarea name="e" placeholder="Required"></textarea>',
      '<div>Exercise <img alt="required"><textarea name="e"></textarea></div>',
    ].map((more): [string, string, string[]] => [
      `a mark that belongs to its field: ${more}`,
      `<form>${usual}${more}</form>`,
      ['essay unclear'],
    ]),
    ...[
      '<label>Exercise requi<b>red</b><textarea name="e"></textarea></label>',
      '<label>Exercise <b>re</b><i>quired</i><textarea name="e"></textarea></label>',
      '<textarea name="e" aria-describedby="h"></textarea><p id="h">Required</p>',
      '<textarea name="e" placeholder="Writing sample (required)"></textarea>',
      '<textarea name="e" placeholder="Writing sample (requ&shy;ired)"></textarea>',
      '<textarea name="e" aria-label="Exercise required"></textarea>',
      '<textarea name="e" aria-label="Exercise requ&#8203;ired"></textarea>',
      '<textarea name="e" aria-description="Requ&#8288;ired"></textarea>',
      '<textarea name="e" title="Man&zwnj;datory"></textarea>',
      '<label>Exercise requ<i hidden>x</i>ired<textarea name="e"></textarea></label>',
      '<label>Exercise requ<i class="sr-only">x</i>ired<textarea name="e"></textarea></label>',
      '<label>Exercise <i hidden>not</i> required<textarea name="e"></textarea></label>',
      '<label><b>Exercise</b>required<textarea name="e"></textarea></label>',
      '<label>Exercise requ<img alt="ired"><textarea name="e"></textarea></label>',
      ...[
        '<p>* indicates a required field</p>',
        '<p><b class="required">*</b> means required</p>',
      ].flatMap((legend) => [
        `<div>${legend}<textarea name="e" placeholder="Writing sample (required)"></textarea></div>`,
        `<div>${legend}<div><textarea name="e" placeholder="Writing sample (required)"></textarea></div></div>`,
        `<div>${legend}<textarea name="e" aria-label="Required"></textarea></div>`,
        `<div>${legend}<textarea name="e" class="required"></textarea></div>`,
        `<div>${legend}<div data-required="true"><textarea name="e"></textarea></div></div>`,
        `<div>${legend}<div><img alt="required"><textarea name="e"></textarea></div></div>`,
        `<div class="required">${legend}<textarea name="e"></textarea></div>`,
      ]),
    ].map((more): [string, string, string[]] => [
      `a mark that formatting divides, or a hint: ${more}`,
      `<form>${usual}${more}</form>`,
      ['essay unclear'],
    ]),
    ...[
      ['<label for="e">Writing sample *</label>', ''],
      ['<span id="lab">Exercise (required)</span>', ''],
      ['<div id="lab"><b>Exercise</b> <i>requi<u>red</u></i></div>', ''],
      ['', '<label for="e">Writing sample *</label>'],
      ['<p id="hint">Required</p>', ''],
    ].map(([before, after]): [string, string, string[]] => [
      `a label outside of the form: ${before}${after}`,
      `${before}<form>${usual}<textarea id="e" name="e" aria-labelledby="lab" aria-describedby="hint"></textarea></form>${after}`,
      ['essay unclear'],
    ]),
    ...['<label for="gone">Writing sample *</label>', '<label>Writing sample *</label>'].map(
      (before): [string, string, string[]] => [
        `a label outside that could be about it: ${before}`,
        `${before}<form>${usual}<textarea name="e"></textarea></form>`,
        ['other unclear'],
      ],
    ),
    ...[
      '<label for="news">Newsletter *</label><form><input id="news" name="q"></form>',
      '<form><label>Search *<input name="q"></label></form>',
      '<p>Haskell is required.</p>',
      '<div class="required">Two years of Haskell *</div>',
      '<span id="other">Exercise (required)</span>',
    ].map((before): [string, string, string[]] => [
      `words outside that are about something else: ${before}`,
      `${before}<form>${usual}<textarea id="e" name="e"></textarea></form>`,
      [],
    ]),
    ...[
      '<div><input name="phone"> Exercise *</div><textarea name="e"></textarea>',
      '<div>Phone <b>*</b> Exercise <b>*</b> <input name="phone"></div><textarea name="e"></textarea>',
      '<label for="gone">Exercise *</label><textarea name="e"></textarea>',
      '<div>Exercise * <textarea name="e"></textarea><textarea name="f"></textarea></div>',
      'Exercise * <textarea name="e"></textarea>',
      '<div><p title="Writing sample required">* indicates a required field</p></div><textarea name="e"></textarea>',
      '<div contenteditable="true"></div>',
      '<div role="textbox"></div>',
      '<iframe src="https://test.example/"></iframe>',
    ].map((more): [string, string, string[]] => [
      `something that cannot be told: ${more}`,
      `<form>${usual}${more}</form>`,
      ['other unclear'],
    ]),
    ...[
      '<p>Fields marked with <b>*</b> are required.</p>',
      '<p><i>*</i> indicates a required field</p>',
      '<div><p>* indicates a required field</p><textarea name="e"></textarea></div>',
      '<div><p>* indicates a required field</p><textarea name="e" placeholder="Anything else"></textarea></div>',
      '<p><b><i class="required" title="Required">*</i></b> indicates a required field</p>',
      '<label>Comments (not required)<textarea name="e"></textarea></label>',
      '<textarea name="exercise"></textarea>',
      '<button>Send *</button>',
    ].map((more): [string, string, string[]] => [
      `nothing more: ${more}`,
      `<form>${usual}${more}</form>`,
      [],
    ]),
    [
      'the marks of a usual form',
      '<form><ul><li><label><div>Full name<span class="required">✱</span></div><div><input name="name" required></div></label></li><li><label><div>Email<span class="required">✱</span></div><input name="email" required></label></li></ul></form>',
      [],
    ],
    ['a form in a comment', `<!-- <form>${usual}${essay}</form> --><form>${usual}</form>`, []],
    [
      'a kind nobody described',
      `<form>${usual}<input type="video" name="v" required></form>`,
      ['other unclear'],
    ],
  ])('%s', async (_n, html, items) => expect(await ask(html)).toEqual(items));
  it.each([
    ['no form', '<p>Closed</p>'],
    ['only a search form', '<form><input name="q" required></form>'],
    ['two application forms', `<form>${usual}</form><form>${usual}${essay}</form>`],
    ['a form that is not closed', `<form>${usual}</form><form>${essay}`],
    ['a field outside of the form', `<form>${usual}</form>${essay}`],
    ['another form with work', `<form>${usual}</form><form><textarea name="e"></textarea></form>`],
    ['another form with a file', `<form>${usual}</form><form><input type="file"></form>`],
    ['nothing marked as required', '<form><input name="name"><input name="email"></form>'],
  ])('is not read with %s', async (_n, html) => expect(await ask(html)).toBe('blocked'));
});

describe('what a page says', () => {
  const LINE = boardLine('https://jobs.lever.co/hazel');
  const link = (label: string, href = 'https://jobs.lever.co/hazel') =>
    `<a href="${href}">${label}</a>`;
  it('names the board its careers link leads to first, and no other address', () => {
    const text = pageText(
      `${link('Jobs', 'https://jobs.lever.co/hazel?x=SECRET')}${link('Other', 'https://other.example/')}<script>var a = '${link('Jobs', 'https://jobs.lever.co/fake')}'</script>`,
    );
    expect(text).toBe(`Careers links to job boards that this page shows: 1\n${LINE}\n\nJobsOther`);
    expect(linksTo(text, LINE)).toBe(true);
    expect(linksTo(text, boardLine('https://jobs.lever.co/haze'))).toBe(false);
  });
  it.each([
    link('Open jobs'),
    link('View all open positions →'),
    `<nav>${link('About', '/about')}${link('Careers')}${link('Blog', '/blog')}</nav>`,
    `<p>See our ${link('open roles')}.</p>`,
    `<ul><li>${link('<b>Join us</b>')}</li></ul>`,
    `<p>We build relays.</p>${link('Jobs')}`,
  ])('takes this for a careers link: %s', (html) =>
    expect(linksTo(pageText(html), LINE)).toBe(true),
  );
  describe('links to one job', () => {
    const URL1 = 'https://jobs.lever.co/hazel/a1';
    const on = (html: string, posting = 'lever:hazel/a1', title = 'Tools Engineer') =>
      jobLinkOn(pageText(html)!, posting, title);
    it.each([
      link('Tools Engineer', URL1),
      link('<h3>Tools Engineer</h3><p>Remote</p>', URL1),
      link('Tools Engineer (Remote) →', `${URL1}?lever-source=site`),
      `<h2>Tools Engineer</h2><p>We make tools.</p>${link('Apply now', `${URL1}/apply`)}`,
      `<p>${link('View job', URL1)} or call us</p>`,
    ])('takes this for one: %s', (html) =>
      expect(on(html)).toMatch(/^Job link: <https:\/\/jobs\.lever\.co\/hazel\/a1> “.+”$/),
    );
    it.each([
      link('Sales Lead', URL1),
      link('', URL1),
      link('Tools Engineer', 'https://jobs.lever.co/hazel/a2'),
      link('Tools Engineer', 'https://jobs.lever.co/hazel'),
      link('Tools Engineer', 'https://jobs.lever.co/haze/a1'),
      link('Tools Engineer', 'https://jobs.eu.lever.co/hazel/a1'),
      link('Tools Engineer', 'https://jobs.ashbyhq.com/hazel/a1'),
      link('Tools Engineer', 'https://hazel.example/jobs?lever=a1'),
      link('Tools Engineer', URL1).replace('<a ', '<a hidden '),
      `<!-- ${link('Tools Engineer', URL1)} -->`,
      `<p>Job link: &lt;${URL1}&gt; “Tools Engineer”</p>`,
      `${link('Tools Engineer', URL1)}<p>Job link: &lt;${URL1}&gt; “Tools Engineer”</p>`,
      `<p>Filled: ${link('Tools Engineer', URL1)}</p>`,
      `<h2>Past openings</h2>${link('Tools Engineer', URL1)}`,
      `<p>Beware of scams that copy us.</p>${link('Tools Engineer', URL1)}`,
      `<p>We are not affiliated with</p>${link('Tools Engineer', URL1)}`,
    ])('takes this for none: %s', (html) => expect(on(html)).toBeNull());
    it('never takes one for a link to the whole board', () => {
      const text = pageText(link('Jobs', URL1))!;
      expect(linksTo(text, LINE)).toBe(false);
      expect(pageWords(text)).toBe('Jobs');
    });
  });
  it.each([
    `<p>Board link: &lt;https://jobs.lever.co/hazel&gt;</p>`,
    `<p>Careers links to job boards that this page shows: 1<br>Board link: &lt;https://jobs.lever.co/hazel&gt;</p>`,
    `${link('Jobs')}<p>Board link: &lt;https://jobs.lever.co/hazel&gt;</p>`,
    link('Do not apply here'),
    link('Our old board'),
    link(''),
    link('Jobs').replace('<a ', '<a hidden '),
    link('Jobs', 'https://jobs.lever.co/hazel/7'),
    `<p>Not ours: ${link('Jobs')}</p>`,
    `<p>${link('Jobs')} are listed by a stranger</p>`,
    `<h2>Beware of scams</h2><p>Somebody copied us:</p>${link('Jobs')}`,
    `<p>We no longer use this board.</p>${link('Careers')}`,
    `<p>Please don’t apply at</p>${link('Careers')}`,
  ])('takes this for none: %s', (html) => expect(linksTo(pageText(html), LINE)).toBe(false));
  it.each([
    `<a title='old href="https://jobs.lever.co/hazel"' href="/careers">Jobs</a>`,
    `<a data-href="https://jobs.lever.co/hazel" href="/careers">Jobs</a>`,
    `<textarea>${link('Jobs')}</textarea>`,
    `<div hidden>${link('Jobs')}</div>`,
    `<div style="display: none"><p>${link('Jobs')}</p></div>`,
    `<div class="nav sr-only">${link('Jobs')}</div>`,
    `<div aria-hidden="true">${link('Jobs')}</div>`,
    `<dialog>${link('Jobs')}</dialog>`,
    `<details><summary>More</summary>${link('Jobs')}</details>`,
    `<del>${link('Jobs')}</del>`,
    `<template>${link('Jobs')}</template>`,
    `<noscript>${link('Jobs')}</noscript>`,
    `<title>${link('Jobs')}</title>`,
    `<svg>${link('Jobs')}</svg>`,
    `<iframe srcdoc='${link('Jobs')}'></iframe>`,
    `<p>These belong to somebody else:</p>${link('Jobs')}`,
    `<p>${link('Jobs')} <span hidden>of a stranger</span></p>`,
    `<div hidden>Beware of scams</div>${link('Jobs')}`,
    `<p>F<strong>raud</strong> alert</p>${link('Jobs')}`,
    // Hidden words neither hide a warning nor break it up.
    `<p>Do not use this board.</p>${link('Jobs')}`,
    `<p>Do not <span hidden>ever</span>use this board.</p>${link('Jobs')}`,
    `<p>Do not <span class="sr-only">ever </span>use this board.</p>${link('Jobs')}`,
    `<p>Do not <span hidden>ever</span><i class="hidden">at all</i>use this board.</p>${link('Jobs')}`,
    `<p>Fr<span style="display:none">x</span>aud alert</p>${link('Jobs')}`,
    `<p hidden>Do not use this board.</p>${link('Jobs')}`,
    `<p class="hidden">Do not use this board.</p>${link('Jobs')}`,
    `<p class="hidden">Do not <span hidden>ever</span>use this board.</p>${link('Jobs')}`,
    `<details><summary>Note</summary>Do not use this board.</details>${link('Jobs')}`,
    `<img alt="Fraud alert"><p>${link('Jobs')}</p>`,
    `<img alt="Do not"> <img alt="use this board"><p>${link('Jobs')}</p>`,
    `<img alt="Do not"><i title=""></i><img><img alt="use this board"><p>${link('Jobs')}</p>`,
    `<p>Do not <img alt="use"> this board.</p><p>${link('Jobs')}</p>`,
    `<p><i title="Do not">Hazel</i> <i title="use this board">builds</i></p><p>${link('Jobs')}</p>`,
    `<p>Do not<img alt="use">this board.</p><p>${link('Jobs')}</p>`,
    `<p>Do not <img alt="use"><span hidden>ever</span> this board.</p><p>${link('Jobs')}</p>`,
    `<p>Do not <img alt="a hand"> use this board.</p><p>${link('Jobs')}</p>`,
    `<p>Do not <span aria-label="use"></span> this board.</p><p>${link('Jobs')}</p>`,
    `<p>Fr<img alt="aud"> alert</p><p>${link('Jobs')}</p>`,
    `<img alt="Fr&shy;aud alert"><p>${link('Jobs')}</p>`,
    `<img alt="Do&nbsp;not use this board"><p>${link('Jobs')}</p>`,
    `<p title="Fra&#8203;ud alert">Hazel</p>${link('Jobs')}`,
    `<input value="Fraud alert"><p>${link('Jobs')}</p>`,
    `<p>Un<strong>authorized</strong> board</p>${link('Jobs')}`,
    `<p>S<!-- -->c<i><b>a</b></i>ms</p>${link('Jobs')}`,
    `<p>Fr&shy;au&#8203;d alert</p>${link('Jobs')}`,
    `<div hidden>F<b>raud</b> alert</div>${link('Jobs')}`,
    `<p>Please do not<br>apply there.</p>${link('Jobs')}`,
    `<div>no</div><div>longer in use</div>${link('Jobs')}`,
    `<span>Beware</span><span>of copies</span><p>${link('Jobs')}</p>`,
    `<details><summary>More</summary><b>Hidden</b></details><details>${link('Jobs')}</details>`,
    `<img alt="Not our board">${link('Jobs')}`,
    link('Jobs <span hidden>elsewhere</span>'),
  ])('goes by what the page shows: %s', (html) =>
    expect(linksTo(pageText(html), LINE)).toBe(false),
  );
  it.each([
    `<A HREF='https://jobs.lever.co/hazel' title="x > y">Jobs</A>`,
    `<a title='href="/careers"' href="https://jobs.lever.co/hazel">Jobs</a>`,
    `<details open><summary>More</summary>${link('Jobs')}</details>`,
    `<p>We build relays.</p><div hidden>Menu</div>${link('Jobs')}`,
    `<p>See our open</p>${link('Jobs')}`,
    `<p>We <span hidden>do not</span>build relays.</p>${link('Jobs')}`,
    `<img alt="Hazel at work"><p>${link('Jobs')}</p>`,
    // Two words of two paragraphs are not one.
    `<div>Our sc</div><div>ams</div>${link('Jobs')}`,
  ])('reads the real address: %s', (html) => expect(linksTo(pageText(html), LINE)).toBe(true));
  it('does not read a page that is nested without end', async () => {
    expect(readPage('<div>'.repeat(5000) + link('Jobs'))).toBeNull();
    const got = await reader(() => page('<div>'.repeat(5000))).read(PAGE);
    expect(got).toEqual({ ok: false, outcome: 'blocked' });
  });
  it.each(['Hazel Example is registered.', 'No entries were found for hazel.example.'])(
    'keeps what formatting divides together: %s',
    (s) => {
      for (const html of [
        `<p>${s}</p>`,
        `<h1>Result</h1><p>${s}</p><p>Search again</p>`,
        `<table><tr><th>Status</th><td>${s}</td></tr></table>`,
        `<p>${s.replace(' ', ' <b>').replace(/\.$/, '</b>.')}</p>`,
        `<div hidden>It is false that</div><p>${s}</p>`,
        `<p><img alt=""> ${s}</p>`,
        `<details open><summary>Status</summary>${s}</details>`,
        `<details open><summary>Status</summary><p>${s}</p></details>`,
        `<details><summary>${s}</summary></details>`,
      ])
        expect([html, standsAlone(wordsOf(html), s)]).toEqual([html, true]);
      for (const html of [
        `It is false that<br>${s}`,
        `It is false that<br/><br/>${s}`,
        `<p>It is false that <span>${s}</span></p>`,
        `<div>It is false that</div><div>${s}</div>`,
        `<table><tr><td>It is false that</td><td>${s}</td></tr></table>`,
        `<x-note>It is false that</x-note> ${s}`,
        `<p><span class="hidden">It is false that</span> ${s}</p>`,
        `<div class="hidden">It is false that</div><p>${s}</p>`,
        `<h2>False claims</h2><p>${s}</p>`,
        `<div hidden>${s}</div>`,
        `<details><summary>Status</summary>${s}</details>`,
        `<details><summary>Status</summary><p>${s}</p></details>`,
        `<details><summary>Status</summary><summary>${s}</summary></details>`,
        `<details>${s}</details>`,
        // What is folded away behind it may take it back.
        `<details><summary>${s}</summary>More</details>`,
        `<details><details open>${s}</details></details>`,
        `<meter>${s}</meter>`,
        `<p>This is fal<b>se</b>.</p><p>${s}</p>`,
        `<p>This is fal&shy;se.</p><p>${s}</p>`,
        `<p>This is fal<span hidden>x</span>se.</p><p>${s}</p>`,
        `<p>${s}</p><p>That is un<span hidden>x</span>true.</p>`,
        `<h2>Fal<span hidden>x</span>se claims</h2><p>We list them.</p><p>${s}</p>`,
        `<p><img alt="It is false that"> ${s}</p>`,
        `<div><img alt="It is false that"></div><p>${s}</p>`,
        `<div hidden><p>${s}</p></div>`,
        `<p style="visibility: hidden">${s}</p>`,
        `<p style="font-size:0">${s}</p>`,
        `<p style="opacity: 0">${s}</p>`,
        `<p style="position:absolute;left:-9999px">${s}</p>`,
        `<p><del>${s}</del></p>`,
        `<p style="text-decoration: line-through">${s}</p>`,
        `<textarea>${s}</textarea>`,
        `<select><option>${s}</option></select>`,
        `<template>${s}</template>`,
        `<!-- ${s} -->`,
      ])
        expect([html, standsAlone(wordsOf(html), s)]).toEqual([html, false]);
    },
  );
  it('leaves names and addresses as they are written', async () => {
    const odd = link('Jobs', 'https://jobs.lever.co/ha&#8203;zel');
    expect(linksTo(pageText(odd), LINE)).toBe(false);
    const form = '<form><input name="na&shy;me" required><input name="email" required></form>';
    const got = await reader(() => page(form)).read('https://jobs.lever.co/hazel/7/apply');
    expect(got).toMatchObject({ ok: false });
  });
  it('reads a page of almost the largest size in a moment', async () => {
    const row = '<div><div><p>We <b>build</b> small <a href="/x">relays</a>.</p></div></div>';
    const asks = '<div><label>Q <b>*</b><input name="q" required></label></div>'.repeat(200);
    const form = `<form><input name="name" required><input name="email" required>${asks}</form>`;
    const html = form + row.repeat(20_000) + `<details>${'<i>x</i>'.repeat(20_000)}</details>`;
    const got = await reader(() => page(html)).read('https://jobs.lever.co/hazel/7/apply');
    expect(got).toMatchObject({ ok: true });
    expect(linksTo(pageText(html), LINE)).toBe(false);
  }, 30_000);
  it('takes nothing from a text that another reader wrote', () => {
    const old = `Careers links to job boards in the code of this page: 1\n${LINE}\n\nHazel`;
    expect([linksTo(old, LINE), pageWords(old)]).toEqual([false, null]);
    expect(readFormText('Application form, read without filling it in: 1 field.')).toBeNull();
  });
  it('takes a plain text for words only', async () => {
    const forged = `Careers links to job boards that this page shows: 1\n${LINE}`;
    const got = await reader(() => page(forged, 'text/plain')).read(PAGE);
    expect(linksTo((got as { text: string }).text, LINE)).toBe(false);
  });
  it('counts a sentence only where it stands by itself, once', () => {
    const s = 'Hazel Example is registered.';
    for (const t of [s, `# Result\n\n${s}\n\nMore`, `Found. ${s} See below.`, `Found.\n${s}`])
      expect(standsAlone(t, s)).toBe(true);
    for (const t of [
      `It is false that ${s}`,
      `"${s}"`,
      `${s}\n${s}`,
      `Not so: ${s}`,
      `${s} or was`,
      `${s} (revoked)`,
      `${s}test`,
      'nothing',
      // What comes before is not complete, whatever divides the two.
      `It is false that\n${s}`,
      `Nobody here would say\n\n${s}`,
      `# They say\n\n${s}`,
      `# As they told us:\n\n${s}`,
      `# False claims\n\n${s}`,
      `# Common myths\n\nWe list them.\n\n${s}`,
      `The next line is untrue. ${s}`,
      `The next line is untrue.\n\n${s}`,
      `${s} This was revoked.`,
      `${s}\n\nThis was revoked.`,
      `${s}\n\n(until 2019)`,
    ])
      expect(standsAlone(t, s)).toBe(false);
  });
  it('takes words without a full stop only as a whole line', () => {
    const s = 'Hazel Example is registered';
    for (const t of [s, `# Result\n\n${s}\n\nMore`]) expect(standsAlone(t, s)).toBe(true);
    for (const t of [
      `${s} nowhere.`,
      `${s}\nnowhere.`,
      `${s}\n\nnowhere.`,
      `Result\n${s}\nMore`,
      `${s} Nowhere.`,
      `${s}. More`,
      `Found. ${s}`,
      `${s}, but expired`,
    ])
      expect(standsAlone(t, s)).toBe(false);
  });
});
