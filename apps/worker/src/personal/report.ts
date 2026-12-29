import { applications, discovery, inference, verification, work, type TenantHandle } from '@wma/db';
import { SCHEDULE_NAMES, scheduleTurn, type PersonalPaths } from '@wma/db/ops';

const out = (s: string) => process.stdout.write(`${s}\n`);
const list = (o: Record<string, number>) =>
  Object.entries(o)
    .filter(([, n]) => n)
    .map(([k, n]) => `${n} ${k.replaceAll('_', ' ')}`)
    .join(', ') || 'none';

/** What the unattended work came to, for a terminal. The same is on the page Openings. */
export async function report(h: TenantHandle, me: string, paths: PersonalPaths): Promise<number> {
  const [all, passes, sites, employers, runs, tried, research, plan] = [
    await work.openings(h, me),
    await work.latestPasses(h, me, 5),
    await work.webCounts(h, me),
    await work.employers(h, me),
    await discovery.latestRuns(h, me, 3),
    await applications.listAttempts(h, me),
    await verification.researchStatus(h, me),
    await inference.inferenceStatus(h, me, new Date()),
  ];
  const by = (key: (o: work.Opening) => string) => {
    const n: Record<string, number> = {};
    for (const o of all) if (key(o)) n[key(o)] = (n[key(o)] ?? 0) + 1;
    return n;
  };
  out(
    `schedules        ${SCHEDULE_NAMES.map((s) => `${s} ${scheduleTurn(paths, s) ? 'ON' : 'off'}`).join(', ')}`,
  );
  for (const [site, n] of Object.entries(sites)) out(`${site.padEnd(17)}${list(n)}`);
  out(`openings         ${list(by((o) => (o.gone ? 'gone' : o.state)))}`);
  out(
    `recommended      ${list(by((o) => (o.state === 'ranked' && !o.gone ? (o.recommendation ?? 'not usable') : '')))}`,
  );
  out(
    `employers        ${list(employers.reduce<Record<string, number>>((n, e) => ({ ...n, [e.state]: (n[e.state] ?? 0) + 1 }), {}))}`,
  );
  out(
    `researched       ${research.employers.filter((e) => e.reader !== verification.COLLECTED).length} read, ${research.employers.length} with pages, standard ${research.standard ? 'on' : 'off'}`,
  );
  out(`attempts         ${tried.length}`);
  const grant = await applications.currentGrant(h, me, { now: () => new Date() });
  const can = await applications.grantOptions(h, me, { now: () => new Date() });
  const ready = `resume ${can.resume ? 'filed' : 'NOT filed'}, ${can.items.length} facts and answers to give away`;
  out(
    `may apply        ${grant ? (grant.covers ? `yes, until ${grant.expires_at}` : 'no: the permission no longer fits') : 'no: you gave no standing permission'}; ${ready}`,
  );
  out(`calls            ${list(plan.calls)}`);
  for (const p of passes) {
    out(
      `pass ${p.started_at} ${p.status}${p.scheduled ? ', by the clock' : ''}${p.finished_at ? `, until ${p.finished_at}` : ''}`,
    );
    for (const s of p.steps)
      out(`  ${s.step}: ${s.status}, ${list(s.counts)}${s.detail ? ` (${s.detail})` : ''}`);
  }
  for (const r of runs) {
    const bad = r.sources.filter((s) => s.status !== 'ok');
    out(
      `run ${r.started_at} ${r.status}, ${r.sources.length} sources${bad.length ? `, not whole: ${bad.map((s) => s.source).join(', ')}` : ''}`,
    );
  }
  for (const o of all.filter((x) => x.state === 'ranked' && !x.gone).slice(0, 25))
    out(`${String(o.score).padStart(4)} ${o.recommendation} | ${o.label} | ${o.url}`);
  return 0;
}
