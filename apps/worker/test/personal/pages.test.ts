import { describe, expect, it, vi } from 'vitest';
import { pageReader, pageText, readFormText } from '../../src/personal/pages';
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
  it('asks Greenhouse for the questions of a form, through its public interface', async () => {
    const questions = [
      { required: true, label: 'x', fields: [{ name: 'resume', type: 'input_file' }] },
      { required: true, label: 'x', fields: [{ name: 'question_1', type: 'input_text' }] },
      {
        required: true,
        label: 'x',
        fields: [{ name: 'question_2', type: 'multi_value_single_select' }],
      },
    ];
    const r = reader(() => page(JSON.stringify({ questions }), 'application/json'));
    const got = await r.read('https://boards.greenhouse.io/embed/job_app?for=hazel&token=7');
    expect(r.send.mock.calls[0]).toMatchObject([
      'https://boards-api.greenhouse.io/v1/boards/hazel/jobs/7?questions=true',
      { redirect: 'manual' },
    ]);
    const { items } = readFormText((got as { text: string }).text)!;
    expect(items.map((i) => [i.what, i.obligation])).toEqual([
      ['attachment', 'required'],
      ['other', 'unclear'],
      ['other', 'required'],
    ]);
  });
});

describe('what a page says', () => {
  it('names the boards it links to, and no other address', () => {
    const text = pageText(
      '<a href="https://jobs.lever.co/hazel/1?x=SECRET">Jobs</a><a href="https://other.example/">Other</a><script>var a = \'<a href="https://jobs.lever.co/fake">\'</script>',
    );
    expect(text).toBe('JobsOther\n\nBoard link: <https://jobs.lever.co/hazel>');
  });
  it('counts a sentence only where it stands by itself, once', () => {
    const s = 'Hazel Example is registered.';
    expect(standsAlone(`Result\n${s}\nMore`, s)).toBe(true);
    for (const t of [`It is false that ${s}`, `"${s}"`, `${s}\n${s}`, `Not so: ${s}`, 'nothing'])
      expect(standsAlone(t, s)).toBe(false);
  });
});
