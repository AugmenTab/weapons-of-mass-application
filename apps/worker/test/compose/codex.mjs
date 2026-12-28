#!/usr/local/bin/node
/**
 * Stands in for the Codex CLI in tests/compose/reading.sh, behind the real service and its gate.
 * It answers for the made-up sentences below. `$CODEX_HOME/how.json` changes how it behaves, and
 * `$CODEX_HOME/calls` counts what it was started for. Everything about it is made up.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const home = process.env.CODEX_HOME;
const args = process.argv.slice(2);
const how = existsSync(`${home}/how.json`)
  ? JSON.parse(readFileSync(`${home}/how.json`, 'utf8'))
  : {};
const event = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);
appendFileSync(`${home}/calls`, `${args[0]}\n`);

if (args[0] === 'app-server') {
  const account = how.signed_in ? { type: 'chatgpt', planType: 'plus' } : null;
  const credits = { hasCredits: false, unlimited: false, balance: how.balance ?? '0' };
  const windows = {
    primary: { usedPercent: 2, windowDurationMins: 300 },
    secondary: { usedPercent: 7, windowDurationMins: 10080 },
  };
  createInterface({ input: process.stdin }).on('line', (l) => {
    const { id } = JSON.parse(l);
    if (id === 1) event({ id, result: {} });
    if (id === 2) event({ id, result: { account, requiresOpenaiAuth: true } });
    if (id === 3 && account) event({ id, result: { rateLimits: { credits, ...windows } } });
    if (id === 3 && !account) event({ id, error: { code: -1, message: 'sign in' } });
  });
} else if (args[0] === 'exec') {
  const sent = readFileSync(0, 'utf8');
  if (how.quota) {
    event({ type: 'error', message: "You've hit your usage limit." });
    process.exit(1);
  }
  const mine = sent.slice(sent.lastIndexOf('\n---\n') + 5).trim();
  const DUTY = 'Every other Thursday night the pager is yours.';
  const hours = { kind: 'workload', what: 'on_call', value: null, obligation: 'required' };
  const reply = mine.startsWith('<posting>')
    ? {
        // Each word has its number in front of it.
        passages: [...mine.matchAll(/^\[(\d+)\] \(\d+ words\) (.*)$/gm)]
          .map(([, n, words]) => [n, words.replace(/\{\d+\}/g, '')])
          .flatMap(([n, words]) =>
            words === DUTY
              ? [
                  {
                    n: Number(n),
                    facts: [{ from: 1, to: 8, fact: JSON.stringify(hours) }],
                    rest: 'all_cited',
                  },
                ]
              : words === 'We like tea.' || words.endsWith('Paid leave')
                ? [{ n: Number(n), facts: [], rest: 'about_company' }]
                : [],
          ),
        alternatives: [],
      }
    : mine.startsWith('The organization:')
      ? {
          identity: [{ page: 's3', quote: 'Alder Example is a maker of garden tools.' }],
          parent: null,
          statements: [
            {
              page: 's1',
              quote: 'Alder Example makes tools for people who keep a garden.',
              subject: 'business',
              field: 'manufacturing',
              connection: 'own_activity',
              entity: 'employer',
              division: null,
              says: 'does',
              standing: 'described',
              period: 'current',
              weight: 'central',
              summary: 'Makes garden tools',
            },
          ],
          looks: [{ subject: 'business', result: 'described', note: '' }],
        }
      : { answers: mine.split('\n').map((l) => ({ n: JSON.parse(l).n, holds: 'yes' })) };
  writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify(reply));
  event({ type: 'turn.completed', usage: { input_tokens: 9, output_tokens: 3 } });
} else process.exit(2);
