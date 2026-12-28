/** One made-up opening with everything a rule needs to verify it, and nothing else. */
export const ID = '00000000-0000-4000-8000-00000000000';
export const GOOD = ['Company: Hazel Example', 'Fully remote. Open to residents of any state.'];
export const post = (
  n: number,
  title: string,
  lines: string[],
  terms: string[] = ['No on-call'],
) => ({
  id: `${ID}${n}`,
  text: title,
  descriptionPlain: lines.join('\n'),
  lists: [
    { text: 'Requirements', content: '<li>At least 2 years of Haskell</li>' },
    { text: 'Terms', content: terms.map((t) => `<li>${t}</li>`).join('') },
  ],
});
/** An office that stands in the fields of the board and nowhere in the text. */
export const inOffice = (n: number, title: string, workplaceType: string, location: string) => ({
  ...post(
    n,
    title,
    ['Company: Hazel Example', 'We make tools for glass shops.'],
    ['Participate in our on-call rotation.'],
  ),
  workplaceType,
  categories: { location },
});
export const BOARD = 'api.lever.co/v0/postings/hazel';
export const FORM = `jobs.lever.co/hazel/${ID}1/apply`;
export const SITE = 'hazel.example/careers';
export const REGISTER = 'register.example.org/search';
export const CONDUCT = 'watch.example.org/hazel.example';
export const html = (body: string) =>
  new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
export const form = (more = '') =>
  html(
    `<form><input type="hidden" name="secret"><input name="name" required><input type="email" name="email" required><input type="file" name="resume" required><textarea name="comments"></textarea>${more}</form>`,
  );
export const WORLD: Record<string, unknown> = {
  [BOARD]: [post(1, 'Tools Engineer', GOOD)],
  [SITE]: html('<h1>Careers</h1><a href="https://jobs.lever.co/hazel">Open jobs</a>'),
  [REGISTER]: html('<p>Hazel Example is an active registered company.</p>'),
  [CONDUCT]: html('<p>No entries were found for hazel.example.</p>'),
  [FORM]: form(),
};
/** `category` is that of the owner’s principle. */
export const settingsFor = (category: string) => ({
  hacker_news: false,
  employers: [
    {
      name: 'Hazel Example',
      domain: 'hazel.example',
      boards: ['https://jobs.lever.co/hazel'],
      pages: [`https://${SITE}`],
    },
  ],
  references: [
    {
      url: `https://${REGISTER}?q={name}`,
      sentence: '{name} is an active registered company.',
      shows: 'registered',
    },
    {
      url: 'https://watch.example.org/{domain}',
      sentence: 'No entries were found for {domain}.',
      shows: 'nothing_found',
      category,
    },
  ],
});
export const SETTINGS = settingsFor('neutral_a');

/**
 * Another made-up employer. Its site links to one posting and never to its board, which has two.
 */
const ROWAN = 'jobs.lever.co/rowan';
export const JOB = `https://${ROWAN}/${ID}1`;
export const JOB_SITE = 'rowan.example/careers';
export const JOB_BOARD = 'api.lever.co/v0/postings/rowan';
export const JOB_REGISTER = REGISTER;
const rowanLines = ['Company: Rowan Example', GOOD[1]!];
export const jobPage = (href = JOB, label = 'Tools Engineer', more = '') =>
  html(`<h1>Careers</h1><ul><li><a href="${href}">${label}</a></li></ul>${more}`);
export const JOB_WORLD: Record<string, unknown> = {
  [JOB_BOARD]: [post(1, 'Tools Engineer', rowanLines), post(2, 'Platform Engineer', rowanLines)],
  [JOB_SITE]: jobPage(),
  [JOB_REGISTER]: html('<p>Rowan Example is an active registered company.</p>'),
  'watch.example.org/rowan.example': html('<p>No entries were found for rowan.example.</p>'),
  [`${ROWAN}/${ID}1/apply`]: form(),
  [`${ROWAN}/${ID}2/apply`]: form(),
};
export const jobSettings = (category: string) => ({
  ...settingsFor(category),
  employers: [
    {
      name: 'Rowan Example',
      domain: 'rowan.example',
      boards: [`https://${ROWAN}`],
      pages: [`https://${JOB_SITE}`],
    },
  ],
});
