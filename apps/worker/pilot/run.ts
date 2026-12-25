import { existsSync, mkdirSync, readFileSync, statSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { chromium } from 'playwright';
import { assertExternalCapability, setStopProbe } from '@wma/shared';
import { z } from 'zod';
import { watch, scan, stories } from './discovery';
import { apply, grant, packet, packetHash, save } from './application';
import { inbox } from './alerts';

async function main() {
  process.umask(0o077);
  const [command, ...args] = process.argv.slice(2);
  if (!command || !['scan', 'inspect', 'dispatch'].includes(command) || args.length)
    throw Error('command');
  const dir = join(homedir(), '.woma-pilot');
  setStopProbe(
    () =>
      existsSync(join(dir, 'STOP')) ||
      Boolean(process.env.WMA_STOP_FILE && existsSync(process.env.WMA_STOP_FILE)),
  );
  assertExternalCapability('lead_fetch');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (statSync(dir).mode & 0o077) throw Error('private folder required');
  const json = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  const settings = watch
    .extend({ alertsFolder: z.string().min(1).optional(), hn: z.boolean().default(true) })
    .parse(
      existsSync(join(dir, 'watch.json'))
        ? json('watch.json')
        : { boards: [], titles: ['engineer', 'developer'] },
    );
  if (!settings.hn && !settings.boards.length && !settings.alertsFolder) throw Error('empty watch');
  let mail = null;
  let mailFailed = false;
  try {
    if (settings.alertsFolder) mail = inbox(settings.alertsFolder);
  } catch {
    mailFailed = true;
  }
  const result = await scan(settings);
  const hn = settings.hn ? await stories() : { jobs: [], failures: [] };
  result.failures.push(...hn.failures);
  if (mailFailed) result.failures.push('Alert folder unavailable');
  const previous = z
    .array(z.string())
    .parse(existsSync(join(dir, 'seen.json')) ? json('seen.json') : []);
  const seen = new Set(previous);
  const fresh = [
    ...hn.jobs.map((j) => j.id),
    ...result.leads.map((j) => j.revision),
    ...(mail?.links.map((l) => l.id) ?? []),
  ].filter((k) => !seen.has(k));
  const publish = (name: string, value: unknown) => {
    const temp = join(dir, randomUUID());
    save(temp, value);
    renameSync(temp, join(dir, name));
  };
  const queue = { ...result, mail, hn: hn.jobs, fresh };
  save(join(dir, 'run-' + randomUUID() + '.json'), queue);
  publish('queue.json', queue);
  publish('seen.json', [...new Set([...previous, ...fresh])]);
  console.log({
    hn: hn.jobs.length,
    listings: result.leads.length,
    titleMatches: result.leads.filter((j) => j.titleMatch).length,
    alertLinks: mail?.links.length,
    unreadable: mail?.unreadable,
    unresolved: mail?.unresolved,
    newOrChanged: fresh.length,
    failures: result.failures,
  });
  if (result.failures.length || mail?.unreadable) {
    process.exitCode = 2;
    return;
  }
  if (command === 'scan') return;
  assertExternalCapability('browser_action');
  const pdf = readFileSync(join(dir, 'resume.pdf'));
  if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) || pdf.length > 5_000_000)
    throw Error('pdf');
  const data = packet.parse(json('contact.json'));
  const grants =
    command === 'dispatch' ? z.array(grant).min(1).max(10).parse(json('approved.json')) : [];
  const browser = await chromium.launch();
  try {
    const outcomes: {
      url: string;
      revision: string;
      packetHash: string;
      outcome: Awaited<ReturnType<typeof apply>>;
    }[] = [];
    for (const job of result.leads) {
      if (job.ats !== 'lever' || !job.titleMatch || job.flags.length) continue;
      const g = grants.find((a) => a.revision === job.revision);
      if (command === 'dispatch' && !g) continue;
      const outcome = await apply(browser, dir, job, g ? { grant: g, data, pdf } : undefined);
      outcomes.push({
        url: job.url,
        revision: job.revision,
        packetHash: packetHash(data, pdf),
        outcome,
      });
      if (outcome === 'uncertain') {
        process.exitCode = 2;
        break;
      }
    }
    const unmatched = grants.filter((g) => !outcomes.some((o) => o.revision === g.revision));
    if (
      unmatched.length ||
      (command === 'dispatch' && outcomes.some((o) => o.outcome !== 'acknowledged'))
    )
      process.exitCode = 2;
    publish(command + '.json', { at: new Date().toISOString(), outcomes, unmatched });
    console.log({
      checked: outcomes.length,
      unmatched: unmatched.length,
      acknowledged: outcomes.filter((o) => o.outcome === 'acknowledged').length,
    });
  } finally {
    await browser.close();
  }
}
main().catch(() => {
  console.error(
    'Pilot stopped. Check mode, STOP, private configuration and installed browser. Reconcile any intent without a receipt before further work.',
  );
  process.exitCode = 1;
});
