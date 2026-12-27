import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The systemd user timer. It only asks, every quarter of an hour and after waking up, whether the
 * daily run is due. The database decides that, so asking twice at once starts one run. The second
 * command sends nothing unless the owner gave a standing permission in the app.
 */
const NAMES = ['woma-discover.service', 'woma-discover.timer'] as const;
const SAFE = /^\/[A-Za-z0-9_./-]+$/;

export function units(o: { worker: string; node: string; home: string }): Record<string, string> {
  for (const p of Object.values(o))
    if (!SAFE.test(p)) throw new Error('a path contains characters a unit file cannot hold');
  return {
    'woma-discover.service': `[Unit]
Description=WoMA: read public job sources when the daily run is due, then apply where you allowed it
[Service]
Type=oneshot
WorkingDirectory=${o.worker}
Environment=WMA_MODE=discover
Environment=WMA_HOME=${o.home}
ExecStart=${o.node} --import tsx src/personal/main.ts due
ExecStart=/usr/bin/env WMA_MODE=apply ${o.node} --import tsx src/personal/apply-main.ts auto
UMask=0077
NoNewPrivileges=yes
`,
    'woma-discover.timer': `[Unit]
Description=WoMA: ask whether the daily run is due
[Timer]
OnCalendar=*:0/15
Persistent=true
[Install]
WantedBy=timers.target
`,
  };
}

/** Writes the two files. Never replaces one that is already there. */
export function writeUnits(dir: string, files: Record<string, string>): void {
  const there = Object.keys(files).find((f) => existsSync(join(dir, f)));
  if (there) throw new Error(`${there} is already there; remove it first`);
  mkdirSync(dir, { recursive: true });
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(dir, f), text, { flag: 'wx', mode: 0o600 });
}
export function removeUnits(dir: string): void {
  for (const f of NAMES) rmSync(join(dir, f), { force: true });
}
