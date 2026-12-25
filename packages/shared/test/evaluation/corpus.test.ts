import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import cases from './corpus/cases.json';
import orderings from './corpus/orderings.json';

/** The corpus is data for measuring readers. These checks only keep it usable. */
const rows = readFileSync(new URL('./corpus/postings.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map(
    (l) =>
      JSON.parse(l) as {
        id: string;
        text: string;
        work: string[];
        pay: string[];
        facts?: { quote: string }[];
      },
  );

it('every posting has one id, known outcomes, and quotes that are in its text', () => {
  expect(new Set([...rows, ...cases].map((r) => r.id)).size).toBe(rows.length + cases.length);
  for (const r of rows) {
    expect(r.work.length * r.pay.length, r.id).toBeGreaterThan(0);
    for (const w of r.work) {
      expect(['clear', 'not_remote', 'unresolved', 'not_asked'], r.id).toContain(w);
    }
    for (const p of r.pay) {
      expect(['reaches', 'below', 'unresolved', 'none', 'not_reached'], r.id).toContain(p);
    }
    for (const f of r.facts ?? []) expect(r.text, r.id).toContain(f.quote);
    // A settled reference states facts. An unresolved one says so instead of leaving them out.
    const open = [...r.work, ...r.pay].includes('unresolved') || r.work.length * r.pay.length > 1;
    expect(open, r.id).toBe(r.facts === undefined);
  }
});
it('the orderings are data, not a test of any parser', () => {
  expect(new Set(orderings.sentences).size).toBe(16);
  expect(orderings.sentences).toEqual(expect.arrayContaining(orderings.leaves_open));
});
