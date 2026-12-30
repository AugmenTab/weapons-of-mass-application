import { existsSync, readFileSync } from 'node:fs';
import { json } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { createDb, inference, leads } from '@wma/db';
import {
  appConnection,
  NOT_READY,
  personalPaths,
  schemaReady,
  stopFlagPresent,
  TURN_ENV,
} from '@wma/db/ops';
import { codexAt } from '@wma/llm';
import type { ReplyIssue } from '@wma/shared';
import {
  readEmployers,
  researchCompare,
  researchImport,
  researchOff,
  researchOn,
  researchStatus,
} from './research/commands';
import { FoundFile, importFound } from './found-import';
import { report } from './report';
import { readSettings } from './settings';
import { runWork } from './work';
import { readWorkSettings, WorkSettingsError } from './work-settings';
import { countingUse, liveClient, readOpenPostings, runLimit } from './semantic';

export class EvaluationError extends Error {
  override name = 'EvaluationError';
}
const fromStdin = () =>
  json(process.stdin).catch(() => {
    throw new EvaluationError('give the file on standard input: ... < found.json');
  });
const out = (s: string) => process.stdout.write(`${s}\n`);
const USAGE = `usage: docker compose run --rm evaluation <command>
  status
  proof
  confirm --no-credits --reload-off
  allow --calls N --per-day N --days N --model NAME
  run [--most N] [--minutes N] [--calls N] [--lead ID]
  employers [--most N] [--minutes N] [--calls N]
  resume
  disable
  work [--minutes N]
  import-found < found.json
  report
  research
  research-import < dossier.json
  research-compare < standard.json
  research-on --reviewed DIGEST < standard.json
  research-off`;
const RESEARCH = ['research', 'research-import', 'research-compare', 'research-on', 'research-off'];

/** Written when the image is built: of everything in it that is ours, and of the CLI. */
const digest = (name: 'build' | 'codex') => {
  const file = `/app/${name}.sha256`;
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : 'unknown';
};
export const CODEX_URL = 'http://codex:4400';
const list = (o: Record<string, number>) =>
  Object.entries(o)
    .map(([k, n]) => `${n} ${k.replaceAll('_', ' ')}`)
    .join(', ') || 'none';
/** Stage, code, field and limit of what was wrong with a reply. No words of it are kept anywhere. */
const showIssues = (issues: readonly ReplyIssue[]) =>
  issues.forEach((i) =>
    out(
      `  not taken      ${i.count} ${[i.stage, i.code, i.path || 'reply', i.constraint ?? '-'].join(' | ')}`,
    ),
  );

function options(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      options: {
        'no-credits': { type: 'boolean' },
        'reload-off': { type: 'boolean' },
        calls: { type: 'string' },
        'per-day': { type: 'string' },
        days: { type: 'string' },
        model: { type: 'string' },
        most: { type: 'string' },
        minutes: { type: 'string' },
        lead: { type: 'string' },
        reviewed: { type: 'string' },
      },
    }).values;
  } catch {
    throw new EvaluationError(USAGE);
  }
}
const whole = (s: string | undefined, name: string, most: number, fallback?: number) => {
  const n = s === undefined ? fallback : Number(s);
  if (n === undefined || !Number.isInteger(n) || n < 1 || n > most)
    throw new EvaluationError(`--${name} has to be a whole number from 1 to ${most}`);
  return n;
};

type State = Awaited<ReturnType<typeof inference.inferenceStatus>>;
/** One word for where things stand, and what to do about it. */
export function standing(s: State, stopped: boolean): [string, string] {
  if (stopped)
    return ['blocked', 'STOP is set. Lift it with: docker compose run --rm admin resume'];
  if (!s.permission)
    return s.ended === 'credits_seen'
      ? ['blocked', 'credits were seen on the account, and the permission ended']
      : s.ended === 'other_account'
        ? ['blocked', 'another account is signed in. Look at it, then: evaluation confirm']
        : ['offline', 'no permission. Postings with unread passages wait. See: evaluation allow'];
  if (s.permission.used >= s.permission.max_calls)
    return ['paused', 'every permitted call is used'];
  if (s.permission.used_today >= s.permission.max_per_day)
    return ['paused', 'the calls of the last 24 hours are used. It goes on later'];
  const quota = s.paused.find((p) => p.reason === 'quota_exhausted');
  if (quota) return ['paused', 'your plan had no usage left. When it has again: evaluation resume'];
  return s.last_done
    ? ['active', 'evaluation run']
    : ['ready', 'nothing was read yet: evaluation run'];
}

export async function main(argv: string[], stopped: boolean): Promise<number> {
  const [command, ...rest] = argv;
  if (
    ![
      'status',
      'proof',
      'confirm',
      'allow',
      'run',
      'employers',
      'work',
      'import-found',
      'report',
      'resume',
      'disable',
      ...RESEARCH,
    ].includes(command ?? '')
  ) {
    out(USAGE);
    return 2;
  }
  const o = options(rest);
  const paths = personalPaths(process.env.WMA_HOME!);
  const at = appConnection(paths);
  if (!at) throw new EvaluationError('there is no personal instance yet; run docker compose up -d');
  if (!schemaReady(paths)) throw new EvaluationError(NOT_READY);
  const db = createDb(at.url);
  const now = () => new Date();
  try {
    const owner = await db.localOwner();
    if (!owner) throw new EvaluationError('no owner yet; run docker compose up -d');
    const h = db.forTenant(owner.tenantId);
    const me = owner.userId;
    if (command === 'report') return await report(h, me, paths);
    if (command === 'import-found') {
      const file = FoundFile.safeParse(await fromStdin());
      if (!file.success) {
        const i = file.error.issues[0]!;
        throw new EvaluationError(`this file does not fit: ${i.path.join('.')}, ${i.message}`);
      }
      out(`kept: ${list(await importFound(h, me, file.data, now()))}`);
      return 0;
    }
    if (command === 'research') return await researchStatus(h, me);
    if (command === 'research-import') return await researchImport(h, me);
    if (command === 'research-compare') return await researchCompare(h, me, now);
    if (command === 'research-on') return await researchOn(h, me, o.reviewed);
    if (command === 'research-off') return await researchOff(h, me);
    if (command === 'disable') {
      out((await inference.endPermission(h, me, 'revoked', now())) ? 'ended' : 'there was none');
      return 0;
    }
    if (command === 'resume') {
      out(`${await inference.resumeAll(h, me)} waiting operations may be tried once more`);
      return 0;
    }
    // Together with "allow" the flags count only when nothing current is on record, so that
    // giving another permission never makes an old statement look new.
    const said = await inference.currentConfirmation(h, me, now());
    if (command === 'confirm' || (command === 'allow' && !said)) {
      if (!o['no-credits'] || !o['reload-off'])
        throw new EvaluationError(
          'look at your ChatGPT account first. Then: evaluation confirm --no-credits (the balance is zero) --reload-off (automatic reload is off)',
        );
      await inference.confirmAccount(h, me, now());
      if (command === 'confirm') out('kept. It holds for 30 days, whatever happens to permissions');
    }
    if (command === 'allow') {
      if (!o.model) throw new EvaluationError('--model is missing');
      const calls = whole(o.calls, 'calls', inference.MOST_CALLS);
      await inference.givePermission(
        h,
        me,
        {
          model: o.model,
          max_calls: calls,
          max_per_day: whole(o['per-day'], 'per-day', calls),
          days: whole(o.days, 'days', inference.MOST_DAYS),
        },
        now(),
      );
      out('permitted. Nothing was read yet');
    }
    const s = await inference.inferenceStatus(h, me, now());
    const model = s.permission?.model ?? s.last_done?.model;
    const [build, cli] = [digest('build'), digest('codex')];
    const known = build !== 'unknown' && cli !== 'unknown' && model !== undefined;
    const shown = known ? await inference.liveProof(h, me, { build, cli, model }) : null;
    if (command === 'proof') {
      out(
        shown
          ? 'shown: this image had Codex read a posting, and a decision rests on it'
          : 'not shown for this image, this CLI and this model. Give a permission, then: evaluation run',
      );
      if (shown) out(JSON.stringify({ build, cli, model, ...shown }, null, 2));
      return shown ? 0 : 1;
    }
    const [word, next] = standing(s, stopped);
    if (command !== 'run' && command !== 'employers' && command !== 'work') {
      const p = s.permission;
      out(`state            ${word}`);
      out(`next             ${next}`);
      if (p)
        out(
          `permission       ${p.used} of ${p.max_calls} calls, ${p.used_today} of ${p.max_per_day} in 24 hours, ${p.model}, until ${p.expires_at.toISOString()}`,
        );
      out(
        `account          ${s.confirmation ? `automatic reload off, by your word of ${s.confirmation.said_at.toISOString()}, holds until ${s.confirmation.valid_until.toISOString()}` : 'no current word of yours. See: evaluation confirm'}`,
      );
      const open = await leads.openLeads(h, me, { now });
      let unread = 0;
      for (const l of open) if ((await leads.unreadTexts(h, me, l.id)).length) unread++;
      out(`postings         ${open.length} open, ${unread} with passages that nobody read`);
      out(`calls            ${list(s.calls)}`);
      out(`waiting          ${list(Object.fromEntries(s.paused.map((x) => [x.reason, x.count])))}`);
      out(
        `shown live       ${shown ? `yes, evaluation ${shown.evaluation} of ${shown.lead_id}` : 'not with this image'}`,
      );
      out(
        `last reply       ${s.last_done ? `${s.last_done.at.toISOString()} ${s.last_done.model}` : 'never'}`,
      );
      return 0;
    }
    // The unattended work finds out by itself when the plan has usage again.
    if (word === 'offline' || word === 'blocked' || !s.permission) {
      out(`nothing was sent: ${word}. ${next}`);
      return 1;
    }
    if (existsSync(paths.maintenanceFile)) {
      out('a backup is running; nothing was sent');
      return 1;
    }
    const gone = new AbortController();
    const halted = () =>
      stopFlagPresent() || existsSync(paths.maintenanceFile) || !schemaReady(paths);
    // STOP also ends a call that is under way.
    const watch = setInterval(() => halted() && gone.abort(), 500);
    const permitted = s.permission.model;
    // One limit for the whole run, over every posting or employer in it.
    const mayCall = runLimit(whole(o.calls, 'calls', inference.MOST_CALLS, inference.MOST_CALLS));
    const use = countingUse(codexAt(CODEX_URL));
    const { port } = use;
    const deps = { now };
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: at.timezone }).format(now());
    const until = new Date(Date.now() + whole(o.minutes, 'minutes', 600, 30) * 60_000);
    try {
      if (command === 'work') {
        let settings;
        try {
          settings = readWorkSettings(paths.configDir);
        } catch (e) {
          if (e instanceof WorkSettingsError) throw new EvaluationError(e.message);
          throw e;
        }
        if (!settings)
          throw new EvaluationError('it has nothing to go by yet: admin set-work-settings < FILE');
        const r = await runWork({
          handle: h,
          userId: me,
          port,
          client: (x) => liveClient(h, me, port, permitted, x, now, build, mayCall),
          settings,
          timezone: at.timezone,
          discovery: readSettings(paths.configDir),
          now,
          until: new Date(Date.now() + whole(o.minutes, 'minutes', 80, 40) * 60_000),
          stopped: halted,
          signal: gone.signal,
          scheduled: process.env[TURN_ENV] !== undefined,
        });
        out(
          r.pass
            ? `pass ${r.pass}: ${r.status}`
            : r.status === 'resting'
              ? 'the last batch is done; the next starts by itself'
              : 'another pass is still going',
        );
        for (const x of r.steps)
          out(`  ${x.step}: ${x.status}, ${list(x.counts)}${x.detail ? ` (${x.detail})` : ''}`);
        (await use.report()).forEach(out);
        return 0;
      }
      if (command === 'employers') {
        const r = await readEmployers(
          h,
          me,
          (x) => liveClient(h, me, port, permitted, { dossier_id: x }, now, build, mayCall),
          {
            most: whole(o.most, 'most', 200, 1),
            until,
            now,
            stopped: halted,
            signal: gone.signal,
          },
        );
        out(`employers        ${list(r.outcomes)}`);
        showIssues(r.issues);
        (await use.report()).forEach(out);
        out(`ended            ${r.ended?.replaceAll('_', ' ') ?? 'every collected page was read'}`);
        return r.ended === null || r.ended === 'enough_for_now' ? 0 : 1;
      }
      const r = await readOpenPostings(
        h,
        me,
        (x) => liveClient(h, me, port, permitted, { observation_id: x }, now, build, mayCall),
        {
          today,
          deps,
          most: whole(o.most, 'most', 500, 5),
          until,
          ...(o.lead ? { only: o.lead } : {}),
          stopped: halted,
          signal: gone.signal,
        },
      );
      const after = await inference.inferenceStatus(h, me, now());
      const made = Object.values(after.calls).reduce((a, b) => a + b, 0);
      const were = Object.values(s.calls).reduce((a, b) => a + b, 0);
      out(`calls            ${made - were}`);
      out(`postings         ${list(r.outcomes)}`);
      showIssues(r.issues);
      out(`claims           ${r.held} of ${r.claims} confirmed`);
      out(`evaluations      ${list(r.changes)}`);
      r.leads.forEach((l) => out(`  ${l.id} ${l.before} > ${l.after}, ${l.facts} facts`));
      (await use.report()).forEach(out);
      out(
        `ended            ${r.ended?.replaceAll('_', ' ') ?? 'every open posting was looked at'}`,
      );
      return r.ended === null || r.ended === 'enough_for_now' ? 0 : 1;
    } finally {
      clearInterval(watch);
    }
  } finally {
    await db.close();
  }
}
