import { form, GOOD, html, post } from './opening';

/**
 * Mixed made-up sources: one opening to apply to, the same one again in a hiring thread, one that
 * the owner's criteria rule out, three whose forms need the owner, and a board that is down.
 */
const LINES = [GOOD[0]!.replace('Hazel', 'Alder'), GOOD[1]!];
/** Lever numbers are unique across boards, so these are not those of `opening.ts`. */
const ID = '00000000-0000-4000-8000-0000000000a';
const job = (n: number, title: string, lines: string[], terms?: string[]) => ({
  ...post(n, title, lines, terms),
  id: `${ID}${n}`,
});
const at = (n: number) => `jobs.lever.co/alder/${ID}${n}`;
const choice = (name: string) =>
  `<input type="radio" name="${name}" value="Yes" required><input type="radio" name="${name}" value="No">`;
export const NEW_QUESTION = `${ID}3/apply`;
/** Asks to prove that a person is there. */
export const PERSON_ONLY = `${ID}4/apply`;
/** Asks something the owner has answered, but did not allow to be given away. */
export const NOT_ALLOWED = `${ID}5/apply`;
export const LICENCE = 'Do you have a driving licence?';
const HN = 'hacker-news.firebaseio.com/v0';
const month = () =>
  new Date().toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const MIXED = (): Record<string, unknown> => ({
  'api.lever.co/v0/postings/alder': [
    job(1, 'Tools Engineer', LINES),
    job(2, 'Data Engineer', [LINES[0]!, 'On-site'], ['Required on-call']),
    job(3, 'Compiler Engineer', LINES),
    job(4, 'Release Engineer', LINES),
    job(5, 'Quality Engineer', LINES),
  ],
  'alder.example/careers': html('<a href="https://jobs.lever.co/alder">Open jobs</a>'),
  'register.example.org/search': html('<p>Alder Example is an active registered company.</p>'),
  'watch.example.org/alder.example': html('<p>No entries were found for alder.example.</p>'),
  [`${at(1)}/apply`]: form(choice('move')),
  [`${at(3)}/apply`]: form(choice('move') + choice('clearance')),
  [`${at(4)}/apply`]: form(choice('move')),
  [`${at(5)}/apply`]: form(choice('move') + choice('licence')),
  'api.ashbyhq.com/posting-api/job-board/willow': undefined,
  [`${HN}/user/whoishiring.json`]: { submitted: [10] },
  [`${HN}/item/10.json`]: { id: 10, title: `Ask HN: Who is hiring? (${month()})`, kids: [11] },
  [`${HN}/item/11.json`]: {
    id: 11,
    text: `Alder Example | Tools Engineer | Remote<p><a href="https://${at(1)}">https://${at(1)}</a>`,
  },
  [`${HN}/jobstories.json`]: [],
});
/** config/discovery.json as the owner would write it once. */
export const MIXED_SETTINGS = (category: string) => ({
  boards: ['https://jobs.ashbyhq.com/willow'],
  employers: [
    {
      name: 'Alder Example',
      domain: 'alder.example',
      boards: ['https://jobs.lever.co/alder'],
      pages: ['https://alder.example/careers'],
    },
  ],
  references: [
    {
      url: 'https://register.example.org/search?q={name}',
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
  // Not the default, so that this day's run is its own.
  at: '00:01',
});
