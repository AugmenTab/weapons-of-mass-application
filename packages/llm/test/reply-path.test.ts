import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReplyIssue } from '@wma/shared';
import {
  pointed,
  PostingReply,
  readForms,
  together,
  uncoveredPassages,
} from '@wma/shared/evaluation';
import { z } from 'zod';
import {
  CheckReply,
  codexAt,
  codexService,
  createLiveClient,
  EmployerCheck,
  EmployerReply,
  outputFormatFor,
  readPosting,
  type AccessSnapshot,
  type OperationRecord,
} from '../src';

/**
 * The whole way of a reply, with nothing replaced but the CLI itself: the request as it is sent,
 * the service, the file the CLI writes, the checks, what is stored, and what is read out of it.
 * All of it is made up.
 */
const PAGER = 'Every other Thursday night the pager is yours.';
const TEA = 'We like tea.';
const SKILLS = 'Haskell or Rust.';
const TEXT = ['Tools Engineer', PAGER, TEA, SKILLS].join('\n');
const onCall = JSON.stringify({
  kind: 'workload',
  what: 'on_call',
  value: null,
  obligation: 'required',
});
const skill = (c: string) =>
  pointed(SKILLS, {
    quote: c,
    fact: {
      kind: 'requirement',
      strength: 'required',
      needs: { test: 'skill', competency: c, level: 'proficient' },
    },
  });
/** A sound reply. Each case below breaks one thing in a copy of it. */
const sound = () => ({
  passages: [
    { n: 1, facts: [] as unknown[], rest: 'about_company' },
    { n: 2, facts: [{ from: 1, to: 8, fact: onCall }] as unknown[], rest: 'all_cited' },
    { n: 3, facts: [] as unknown[], rest: 'about_company' },
    { n: 4, facts: [skill('Haskell'), skill('Rust')] as unknown[], rest: 'all_cited' },
  ] as Record<string, unknown>[],
  alternatives: [
    {
      strength: 'required',
      members: [
        { n: 4, fact: 1 },
        { n: 4, fact: 2 },
      ],
    },
  ] as unknown[],
});
type Reply = ReturnType<typeof sound>;

let dir: string;
let server: Server;
let url: string;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'woma-path-'));
  vi.stubEnv('WMA_MODE', 'read');
  vi.stubEnv('WMA_HOME', '/nowhere');
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`);
  server = codexService({ also: { CODEX_HOME: dir } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cli = join(dir, 'codex');
  // Answers the first question with `first`, the second with a yes to every claim or with `second`.
  writeFileSync(
    cli,
    `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const args = process.argv.slice(2);
const at = (f) => path.join(${JSON.stringify(dir)}, f);
const stdin = fs.readFileSync(0, 'utf8');
const mine = stdin.slice(stdin.lastIndexOf('\\n---\\n') + 5).trim();
const schema = fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8');
const first = mine.startsWith('<posting>');
fs.writeFileSync(at(first ? 'schema1' : 'schema2'), schema);
const said = first ? fs.readFileSync(at('first'), 'utf8')
  : fs.existsSync(at('second')) ? fs.readFileSync(at('second'), 'utf8')
  : JSON.stringify({ answers: mine.split('\\n').map((l) => ({ n: JSON.parse(l).n, holds: 'yes' })) });
fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], said);
`,
  );
  chmodSync(cli, 0o755);
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function go(first: unknown, second?: unknown) {
  const raw = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
  writeFileSync(join(dir, 'first'), raw(first));
  if (second !== undefined) writeFileSync(join(dir, 'second'), raw(second));
  const kept = new Map<string, OperationRecord>();
  const logged: ReplyIssue[] = [];
  const seen = (): AccessSnapshot => ({
    account: { account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true },
    limits: {
      rateLimits: { credits: { hasCredits: false, unlimited: false, balance: '0' } },
      rateLimitsByLimitId: null,
    },
    taken_at: new Date(),
  });
  const calls: string[] = [];
  const llm = createLiveClient(
    { account: async () => seen(), run: codexAt(url).run },
    {
      statement: async () => ({ automatic_reload: 'off', said_at: new Date() }),
      take: async (_k, prompt) => (calls.push(prompt), null),
      settle: async (r) => void logged.push(...r.issues),
      credits: async () => undefined,
    },
    { model: 'm-1' },
  );
  const operations = {
    withSlot: <T>(fn: () => Promise<T>) => fn(),
    read: async (k: string) => structuredClone(kept.get(k) ?? null),
    write: async (k: string, _p: string, r: OperationRecord) =>
      void kept.set(k, structuredClone(r)),
    quotaPause: async () => null,
  };
  const r = await readPosting(llm, TEXT, { operations });
  const x = r.ok ? together(TEXT, readForms(TEXT), r.extraction) : null;
  const words = (q: { start: number; end: number }) => TEXT.slice(q.start, q.end);
  return {
    r,
    calls,
    logged,
    stored: JSON.stringify([...kept.values()]),
    facts: r.ok ? r.extraction.annotations.map((a) => words(a.evidence[0]!)) : [],
    groups: r.ok ? r.extraction.groups.length : 0,
    left: x ? uncoveredPassages(TEXT, x).map(words) : null,
  };
}

describe('a reply on its whole way', () => {
  it('one that is sound loses nothing and leaves no issue', async () => {
    const g = await go(sound());
    expect(g.facts).toEqual([PAGER, 'Haskell', 'Rust']);
    expect([g.groups, g.logged, g.calls]).toEqual([1, [], ['posting-read/5', 'posting-check/4']]);
    expect(g.left).not.toContain(PAGER);
    expect(g.left).not.toContain(TEA);
  });

  const SECRET = 'zebra-crossing-77';
  const group = (...facts: number[]) => ({
    strength: 'required',
    members: facts.map((fact) => ({ n: 4, fact })),
  });
  /** What is broken, what still stands, what must stay unread, and one line of the log. */
  it.each<[string, (r: Reply) => void, string[], string, Partial<ReplyIssue>]>([
    [
      'a group of one',
      (r) => (r.alternatives = [group(1)]),
      [PAGER, 'Rust'],
      'Haskell',
      {
        stage: 'shape',
        code: 'too_small',
        path: 'alternatives[].members',
        constraint: 'minimum 2 array',
      },
    ],
    [
      'a group of an unknown strength',
      (r) => (r.alternatives = [{ ...group(1, 2), strength: SECRET }]),
      [PAGER],
      'Haskell',
      { stage: 'shape', code: 'invalid_value', path: 'alternatives[].strength' },
    ],
    [
      'more facts than a passage may have',
      (r) => (r.passages[2]!.facts = Array(21).fill({ from: 1, to: 1, fact: onCall })),
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'shape', code: 'too_big', path: 'passages[].facts', constraint: 'maximum 20 array' },
    ],
    [
      'words written out',
      (r) => (r.passages[2]!.facts = [{ from: SECRET, to: 3, fact: onCall }]),
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'shape', code: 'invalid_type', path: 'passages[].facts[].from' },
    ],
    [
      'a word for the rest that is not agreed',
      (r) => (r.passages[2]!.rest = SECRET),
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'shape', code: 'invalid_value', path: 'passages[].rest' },
    ],
    [
      'a field that nobody asked for',
      (r) => (r.passages[2]![SECRET] = SECRET),
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'shape', code: 'unrecognized_keys', path: 'passages[]' },
    ],
    [
      'a fact without its words, beside one that is sound',
      (r) => (r.passages[1]!.facts as unknown[]).push({ fact: SECRET }),
      [PAGER, 'Haskell', 'Rust'],
      PAGER,
      { stage: 'shape', code: 'invalid_type', path: 'passages[].facts[].from' },
    ],
    [
      'a fact that is no JSON',
      (r) => (r.passages[2]!.facts = [{ from: 1, to: 3, fact: SECRET }]),
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'fact', code: 'fact_not_json', path: 'passages[].facts[].fact' },
    ],
    [
      'words that the posting does not have',
      (r) => (r.passages[2]!.facts = [{ from: 2, to: 77, fact: onCall }]),
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'evidence', code: 'no_such_words' },
    ],
    [
      'a name in words of its own',
      (r) =>
        (r.passages[2]!.facts = [
          {
            from: 1,
            to: 3,
            fact: JSON.stringify({
              kind: 'technology',
              name: SECRET,
              demand: 'in_use',
              strength: 'unclear',
            }),
          },
        ]),
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'fact', code: 'name_not_in_text', path: 'passages[].facts[].fact' },
    ],
    [
      'a passage spoken of twice',
      (r) => r.passages.push(r.passages[2]!),
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'shape', code: 'passage_malformed' },
    ],
    [
      'a passage left out',
      (r) => r.passages.splice(2, 1),
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'evidence', code: 'passage_omitted' },
    ],
    [
      'a passage with no number',
      (r) => delete r.passages[2]!.n,
      [PAGER, 'Haskell', 'Rust'],
      TEA,
      { stage: 'shape', code: 'invalid_type', path: 'passages[].n' },
    ],
  ])('%s costs that part only, which stays unread', async (_n, spoil, facts, unread, issue) => {
    const reply = sound();
    spoil(reply);
    const g = await go(reply);
    expect(g.r.ok).toBe(true);
    expect(g.facts).toEqual(facts);
    expect(g.left!.join('\n')).toContain(unread);
    expect(g.logged).toContainEqual(expect.objectContaining(issue));
    // Neither the log nor what is stored holds anything that was thrown out of shape.
    expect(JSON.stringify([g.logged, g.r])).not.toMatch(/zebra|pager is|tea\./i);
    if (issue.stage === 'shape') expect(g.stored).not.toContain('zebra');
    expect(g.calls).toHaveLength(2);
  });

  it.each<[string, string, Partial<ReplyIssue>]>([
    ['no JSON', 'zebra {', { stage: 'reply', code: 'not_json' }],
    ['nothing', ' ', { stage: 'reply', code: 'empty' }],
    ['no list of passages', '{"zebra":1}', { stage: 'shape', path: 'passages' }],
  ])('%s: nothing is taken, and the log says why', async (_n, reply, issue) => {
    const g = await go(reply);
    expect(g.r).toMatchObject({ ok: false, reason: 'invalid_result' });
    expect(g.logged).toContainEqual(expect.objectContaining(issue));
    expect(JSON.stringify([g.logged, g.stored, g.r])).not.toContain('zebra');
    expect(g.calls).toHaveLength(1);
  });

  it('a malformed answer in the second look is no yes, and the others count', async () => {
    const yes = (n: number) => ({ n, holds: 'yes' });
    // 1 is the pager, 2 is "Haskell or Rust" as a whole.
    const g = await go(sound(), { answers: [yes(1), { n: 2, holds: 'zebra' }] });
    expect([g.facts, g.groups]).toEqual([[PAGER], 0]);
    expect(g.left!.join('\n')).toContain('Haskell');
    const twice = await go(sound(), { answers: [yes(1), yes(1), yes(2), yes(9)] });
    expect(twice.facts).toEqual(['Haskell', 'Rust']);
    expect(twice.logged.map((i) => i.code).sort()).toEqual(['claim_repeated', 'no_such_claim']);
  });

  it('the CLI is given the limits that the reply is held to', async () => {
    await go(sound());
    const sent = (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown;
    expect(sent('schema1')).toEqual(outputFormatFor(PostingReply).wire);
    expect(sent('schema2')).toEqual(outputFormatFor(CheckReply).wire);
    expect(sent('schema1')).toMatchObject({
      properties: {
        passages: { maxItems: 1000, items: { properties: { facts: { maxItems: 20 } } } },
        alternatives: {
          maxItems: 50,
          items: { properties: { members: { minItems: 2, maxItems: 20 } } },
        },
      },
    });
  });
});

/** Every limit of a format with its place, as the format itself has it. */
const KNOWN = ['minItems', 'maxItems', 'minimum', 'maximum', 'enum'];
const WORDS = ['minLength', 'maxLength', 'pattern', 'format', 'multipleOf'];
const PLAIN = [
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'anyOf',
  'description',
];
type Node = Record<string, unknown>;
function limits(node: unknown, path = ''): string[] {
  if (!node || typeof node !== 'object') return [];
  const n = node as Node;
  const here = KNOWN.filter(
    (k) => k in n && Math.abs(Number(n[k])) !== Number.MAX_SAFE_INTEGER,
  ).map((k) => `${path} ${k} ${JSON.stringify(n[k])}`);
  const under = Object.entries((n.properties as Node) ?? {}).flatMap(([k, p]) =>
    limits(p, `${path}.${k}`),
  );
  const either = ((n.anyOf ?? n.oneOf ?? []) as unknown[]).flatMap((p) => limits(p, path));
  return [...here, ...under, ...either, ...limits(n.items, `${path}[]`)].sort();
}
const keywords = (node: unknown): string[] => {
  if (!node || typeof node !== 'object') return [];
  const n = node as Node;
  const kids = [
    ...Object.values((n.properties as Node) ?? {}),
    ...((n.anyOf ?? []) as unknown[]),
    n.items,
  ];
  return [...Object.keys(n), ...kids.flatMap(keywords)];
};

describe('the format that is sent and the format that is accepted', () => {
  it.each<[string, z.ZodType, string[]]>([
    ['posting', PostingReply, ['.passages[].facts[].fact maxLength']],
    ['posting check', CheckReply, []],
    ['employer', EmployerReply, []],
    ['employer check', EmployerCheck, []],
  ])('%s: every limit goes along, as a rule or in words', (name, schema, words) => {
    const full = z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' });
    const { wire, described } = outputFormatFor(schema);
    expect(limits(wire)).toEqual(limits(full));
    if (name !== 'employer') expect(described).toEqual(words);
    // Only string limits may be in words, and whoever adds a new kind of limit has to look here.
    for (const d of described) expect(WORDS).toContain(d.split(' ').at(-1));
    for (const k of keywords(wire)) expect([...KNOWN, ...PLAIN]).toContain(k);
    const closed = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const n = node as Node;
      if (n.properties) {
        expect(n.required).toEqual(Object.keys(n.properties as Node));
        expect(n.additionalProperties).toBe(false);
      }
      Object.values(n).forEach(closed);
    };
    closed(wire);
  });
});
