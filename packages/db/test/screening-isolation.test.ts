import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { screenVacancy } from '@wma/shared/screening';
import compact from '../../shared/test/fixtures/screening/disclosure-and-duties.json';
import evidence from '../../shared/test/fixtures/screening/evidence.json';
import { expandCompact, expandEvidence } from '../../shared/test/screening/expand';
import { ledger, reports } from '../src';
import { setupEnv, type TestEnv } from './helpers';
import { seedOracle } from './report-fixture';

/**
 * A screening decision is never an application, an activity or a report entry. The screen has no
 * database access at all; this shows the effect: a full replay beside a real history leaves every
 * stored row, frozen report, log candidate and suppression key exactly as it was.
 */
let env: TestEnv;
let root: string;
const now = () => new Date('2026-12-21T18:00:00Z');

beforeAll(async () => {
  env = await setupEnv();
  root = mkdtempSync(join(tmpdir(), 'woma-screening-'));
});
afterAll(async () => {
  await env.cleanup();
  rmSync(root, { recursive: true, force: true });
});

/** Every row this tenant has in any table, so an unexpected write anywhere shows. */
async function everyRow(tenantId: string): Promise<Record<string, string[]>> {
  const { rows: tables } = await env.owner.query<{ name: string }>(
    `select c.table_name as name from information_schema.columns c
       join information_schema.tables t using (table_schema, table_name)
      where c.table_schema = 'public' and c.column_name = 'tenant_id'
        and t.table_type = 'BASE TABLE' order by 1`,
  );
  const out: Record<string, string[]> = {};
  for (const { name } of tables) {
    const { rows } = await env.owner.query<{ row: string }>(
      `select to_jsonb(t)::text as row from "${name}" t where tenant_id = $1 order by 1`,
      [tenantId],
    );
    out[name] = rows.map((r) => r.row);
  }
  return out;
}

it('a full screening replay writes nothing and changes no count', async () => {
  const o = await env.makeTenant();
  const deps = { now, filesDir: root };
  await seedOracle(o, root, deps);
  const week = async () => {
    const r = await reports.createReport(
      o.handle,
      o.userId,
      {
        version: 1,
        request_key: `rq-${randomUUID()}`,
        type: 'employment',
        start: '2026-12-13',
        end: '2026-12-19',
      } as never,
      deps,
    );
    return { id: r.id, metrics: r.data.employment, rows: r.data.rows.length };
  };
  const first = await week();
  const read = async () => ({
    stored: await everyRow(o.id),
    frozen: await reports.getReport(o.handle, o.userId, first.id),
    candidates: await reports.logCandidates(
      o.handle,
      o.userId,
      { start: '2026-12-13', end: '2026-12-19' },
      'America/Chicago',
    ),
    suppressed: await ledger.listLedgerSubmittedJobKeys(o.handle, o.userId),
  });
  const before = await read();
  expect(before.stored.ledger_events!.length).toBeGreaterThan(0);
  expect(before.stored.report_snapshots).toHaveLength(1);

  const inputs = [...compact.cases.map(expandCompact), ...evidence.cases.map(expandEvidence)];
  expect(inputs).toHaveLength(44);
  for (const input of inputs) expect(screenVacancy(input).ok).toBe(true);

  expect(await read()).toEqual(before);
  const second = await week();
  expect({ ...second, id: null }).toEqual({ ...first, id: null });
  expect(first.metrics).toMatchObject({ submitted: 3, interviews: 1, rejections: 1 });
});
