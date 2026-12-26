import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { createDb } from '@wma/db';
import { appUrl, personalPaths, readPersonalConfig } from '@wma/db/ops';
import { prepare, sendApproved } from '../../src/personal/apply-cli';
import { openEndpoint, parts } from './endpoint';

/**
 * The two commands of `personal:apply` against a throwaway instance and an endpoint on this machine:
 * WMA_MODE=apply WMA_HOME=<instance> tsx test/personal/apply-cycle.ts <folder> <prepare <lead>|send>
 */
const [folder, command, lead] = process.argv.slice(2);
const paths = personalPaths(process.env.WMA_HOME!);
const cfg = readPersonalConfig(paths)!;
if (!/^woma-(pt|demo)-/.test(cfg.WMA_COMPOSE_PROJECT)) throw new Error('not a throwaway instance');
const end = await openEndpoint(mkdtempSync(join(folder!, 'endpoint-')));
const db = createDb(appUrl(cfg));
const o = (await db.localOwner())!;
const d = {
  handle: db.forTenant(o.tenantId),
  userId: o.userId,
  evidenceRoot: paths.filesDir,
  now: () => new Date(),
  stopped: () => false,
  endpoint: end.way,
};
const said = command === 'prepare' ? await prepare(d, lead!) : await sendApproved(d);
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
