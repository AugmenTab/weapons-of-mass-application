import { existsSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { applications, createDb } from '@wma/db';
import { appUrl, personalPaths, readPersonalConfig } from '@wma/db/ops';
import { prepare, sayPrepared, sendApproved, sendCovered } from '../../src/personal/apply-cli';
import { MOVE, openEndpoint, parts } from './endpoint';

/**
 * The commands of `personal:apply` against a throwaway instance and an endpoint on this machine:
 * WMA_MODE=apply WMA_HOME=<instance> tsx test/personal/apply-cycle.ts <folder> <prepare <lead> [chosen]|send [unfiled|held]|auto [held]>
 * `chosen`: the page has set two answers already.
 * `held`: with the form filled in, waits for a file `go` in the folder before the form may leave.
 * `unfiled`: from the moment the application arrived, there is no place for its receipt.
 */
const [folder, command, lead, how] = process.argv.slice(2);
const CHOSEN = `<label>Interests <select name="interests" multiple>
<option value="1">Never</option>
<option value="1" selected>A weekly letter about every open job, new office and event, and offers of partner companies</option>
</select></label>
<label>Found through <input name="found" value="https://jobs.example.test/${'campaign-'.repeat(14)}end"></label>`;
const paths = personalPaths(process.env.WMA_HOME!);
const cfg = readPersonalConfig(paths)!;
if (!/^woma-(pt|demo)-/.test(cfg.WMA_COMPOSE_PROJECT)) throw new Error('not a throwaway instance');
const end = await openEndpoint(mkdtempSync(join(folder!, 'endpoint-')));
end.page = () => ({
  fields: `${MOVE}<input type="hidden" name="origin" value="job-board">${how === 'chosen' ? CHOSEN : ''}`,
  // Leaves a moment later, so that it is on record by then that it is being sent.
  script:
    lead === 'held'
      ? `document.forms[0].addEventListener('submit', (e) => {
          e.preventDefault(); setTimeout(() => e.target.submit(), 1500); });`
      : '',
  after: '',
});
const db = createDb(appUrl(cfg));
const o = (await db.localOwner())!;
const d = {
  handle: db.forTenant(o.tenantId),
  userId: o.userId,
  get evidenceRoot() {
    const gone = lead === 'unfiled' && end.posts().length > 0;
    return gone ? join(import.meta.filename, 'not-a-folder') : paths.filesDir;
  },
  now: () => new Date(),
  stopped: () => {
    // Holds this whole process, browser requests included, until the test says so.
    const end = Date.now() + 60_000;
    while (sending && !existsSync(join(folder!, 'go'))) {
      if (Date.now() > end) throw new Error('nobody said go');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    return false;
  },
  endpoint: end.way,
};
let sending = false;
const watch = setInterval(() => {
  if (lead !== 'held') return;
  void applications.listAttempts(d.handle, d.userId).then((all) => {
    sending ||= all.some((a) => a.state === 'sending');
  });
}, 50);
const said =
  command === 'prepare'
    ? sayPrepared(await prepare(d, lead!))
    : command === 'auto'
      ? await sendCovered(d)
      : await sendApproved(d);
clearInterval(watch);
const got = await Promise.all(
  end.posts().map(async (g) => ({
    to: g.host + g.path,
    fields: Object.fromEntries(
      [...(await parts(g))].map(([k, v]) => [
        k,
        typeof v === 'string' ? v : `${v.name}, ${v.size}`,
      ]),
    ),
  })),
);
await db.close();
end.close();
process.stdout.write(JSON.stringify({ said, got }));
