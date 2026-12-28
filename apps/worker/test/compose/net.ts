import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { chromium } from 'playwright';
import { inCompose } from '@wma/db/ops';

/**
 * Preloaded into the real services by tests/compose/overlay.yaml: whatever address they ask for,
 * the container `board` answers. The network they are in has no other way out.
 */
if (process.env.WMA_SYNTHETIC !== '1' || !inCompose())
  throw new Error('only for the Compose checks');
const real = globalThis.fetch;
globalThis.fetch = ((input: string | URL, init?: RequestInit) => {
  const u = new URL(String(input));
  return real(`http://board:8080/${u.host}${u.pathname}${u.search}`, init);
}) as typeof globalThis.fetch;
const connect = net.connect.bind(net) as (...a: unknown[]) => net.Socket;
(net as { connect: unknown }).connect = (...a: unknown[]) =>
  a[0] === 443 ? connect(8443, 'board') : connect(...a);
// A made-up name leads nowhere. It is given a public address, which `fetch` above never asks.
(dns as { lookup: unknown }).lookup = async () => [{ address: '93.184.216.34', family: 4 }];
syncBuiltinESMExports();
const launch = chromium.launch.bind(chromium);
chromium.launch = async (o) => {
  const key = await (await real('http://board:8080/_key')).text();
  return launch({
    ...o,
    args: [...(o?.args ?? []), `--ignore-certificate-errors-spki-list=${key}`],
  });
};
