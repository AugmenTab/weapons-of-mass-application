// Preload (node --import) for startup inspection tests. Records, and blocks, every attempt to
// leave the machine: non-loopback TCP connections, DNS lookups of non-local names, child
// processes and fetches to remote hosts. The report is written to $WMA_EGRESS_REPORT on exit.
import childProcess from 'node:child_process';
import dns from 'node:dns';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

const LOCAL = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0']);
const report = { connections: [], lookups: [], processes: [], fetches: [] };

const proto = net.Socket.prototype;
const realConnect = proto.connect;
const normalize = net._normalizeArgs;
proto.connect = function spyConnect(...args) {
  const [options] = normalize(args);
  if (typeof options.path === 'string') return realConnect.apply(this, args);
  const host = String(options.host ?? 'localhost');
  if (LOCAL.has(host)) return realConnect.apply(this, args);
  report.connections.push(`${host}:${options.port}`);
  queueMicrotask(() => this.destroy(new Error('egress spy: blocked')));
  return this;
};

const realLookup = dns.lookup;
dns.lookup = function spyLookup(hostname, ...rest) {
  if (!LOCAL.has(hostname)) report.lookups.push(hostname);
  return realLookup.call(this, hostname, ...rest);
};
const realPLookup = dns.promises.lookup;
dns.promises.lookup = function spyPLookup(hostname, ...rest) {
  if (!LOCAL.has(hostname)) report.lookups.push(hostname);
  return realPLookup.call(this, hostname, ...rest);
};

for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const real = childProcess[name];
  childProcess[name] = function spyProcess(cmd, ...rest) {
    report.processes.push(String(cmd));
    return real.call(this, cmd, ...rest);
  };
}
syncBuiltinESMExports();

const realFetch = globalThis.fetch;
globalThis.fetch = async function spyFetch(input, init) {
  const url = new URL(typeof input === 'string' ? input : (input.url ?? String(input)));
  if (!LOCAL.has(url.hostname)) {
    report.fetches.push(url.host);
    throw new Error('egress spy: blocked');
  }
  return realFetch(input, init);
};

process.on('exit', () => {
  if (process.env.WMA_EGRESS_REPORT) {
    writeFileSync(process.env.WMA_EGRESS_REPORT, JSON.stringify(report));
  }
});
