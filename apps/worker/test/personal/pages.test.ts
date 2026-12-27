import { describe, expect, it, vi } from 'vitest';
import { boardLine, linksTo, pageReader, pageText, readFormText } from '../../src/personal/pages';
import { standsAlone } from '../../src/personal/judge';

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
  ])('counts %s', async (_n, more, items) =>
    expect(await ask({ questions: usual, ...more })).toEqual(items),
  );
  it.each<[string, object]>([
    ['no questions', {}],
    ['an empty list', { questions: [] }],
    ['no email', { questions: [q('first_name')] }],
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
    expect(text).toBe(
      `Careers links to job boards in the code of this page: 1\n${LINE}\n\nJobsOther`,
    );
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
  it.each([
    `<p>Board link: &lt;https://jobs.lever.co/hazel&gt;</p>`,
    `<p>Careers links to job boards in the code of this page: 1<br>Board link: &lt;https://jobs.lever.co/hazel&gt;</p>`,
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
  it('takes a plain text for words only', async () => {
    const forged = `Careers links to job boards in the code of this page: 1\n${LINE}`;
    const got = await reader(() => page(forged, 'text/plain')).read(PAGE);
    expect(linksTo((got as { text: string }).text, LINE)).toBe(false);
  });
  it('counts a sentence only where it stands by itself, once', () => {
    const s = 'Hazel Example is registered.';
    for (const t of [s, `Result\n${s}\nMore`, `Found. ${s} See below.`])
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
    ])
      expect(standsAlone(t, s)).toBe(false);
  });
  it('takes words without a full stop only as a whole line', () => {
    const s = 'Hazel Example is registered';
    for (const t of [s, `Result\n${s}\nMore`]) expect(standsAlone(t, s)).toBe(true);
    for (const t of [
      `${s} nowhere.`,
      `${s} Nowhere.`,
      `${s}. More`,
      `Found. ${s}`,
      `${s}, but expired`,
    ])
      expect(standsAlone(t, s)).toBe(false);
  });
});
