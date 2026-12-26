import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { personalPaths, readPersonalConfig } from '@wma/db/ops';
import { MIXED } from './mixed';
import { world } from './world';

/**
 * Preloaded into the real commands by `timer-tick.ts`: the network under them is made up. Sources
 * answer from memory, and the job board is an endpoint on this machine. Works on a throwaway
 * instance only.
 */
const cfg = readPersonalConfig(personalPaths(process.env.WMA_HOME!));
if (!cfg || !/^woma-(pt|demo)-/.test(cfg.WMA_COMPOSE_PROJECT))
  throw new Error('not a throwaway instance');
const { TICK_PORT, TICK_KEY, TICK_ASKED } = process.env;
const { fetch } = world(1, MIXED());
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const r = await fetch(input, init);
  appendFileSync(TICK_ASKED!, `${new URL(String(input)).host} ${r.status}\n`);
  return r;
}) as typeof globalThis.fetch;

const real = net.connect.bind(net) as (...a: unknown[]) => net.Socket;
(net as { connect: unknown }).connect = (...a: unknown[]) =>
  a[0] === 443 ? real(Number(TICK_PORT), '127.0.0.1') : real(...a);
syncBuiltinESMExports();
const launch = chromium.launch.bind(chromium);
chromium.launch = (o) =>
  launch({ ...o, args: [...(o?.args ?? []), `--ignore-certificate-errors-spki-list=${TICK_KEY}`] });
