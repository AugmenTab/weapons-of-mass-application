import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Exit } from '../../src/personal/exit';

const site = createServer((s) => {
  s.on('error', () => undefined);
  s.on('data', (d) => s.write(`you said ${String(d)}`));
});
beforeAll(() => new Promise<void>((r) => site.listen(0, '127.0.0.1', r)));
afterAll(() => void site.close());
const dial = () => connect((site.address() as AddressInfo).port, '127.0.0.1');

/** One tunnel as a browser asks for it, and what comes back on it. */
function ask(exit: Exit, to = 'jobs.example.test:443') {
  const s: Socket = connect(Number(new URL(exit.address).port), '127.0.0.1');
  const t = { heard: '', open: true, say: (x: string) => s.write(x) };
  s.on('data', (d) => (t.heard += String(d)));
  s.on('error', () => undefined);
  s.on('close', () => (t.open = false));
  s.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`);
  return t;
}
const soon = () => new Promise((r) => setTimeout(r, 100));

it('lets one connection out for the request, and the next only once it is answered', async () => {
  const exit = await Exit.open('jobs.example.test', dial);
  const [reading, other, port] = [
    ask(exit),
    ask(exit, 'tracker.example.net:443'),
    ask(exit, 'jobs.example.test:80'),
  ];
  await soon();
  expect([reading.heard.includes('200'), other.open, port.open]).toEqual([true, false, false]);

  exit.shut();
  const typing = ask(exit);
  await soon();
  expect([reading.open, typing.open, typing.heard]).toEqual([false, false, '']);

  exit.once();
  const first = ask(exit);
  await soon();
  const second = ask(exit);
  first.say('form');
  await soon();
  expect(first.heard).toContain('you said form');
  expect([second.open, second.heard]).toEqual([true, '']);
  exit.answered();
  await soon();
  expect(second.heard).toContain('200');
  await exit.close();
});
