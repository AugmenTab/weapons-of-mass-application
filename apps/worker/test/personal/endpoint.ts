import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';

/**
 * Stands in for a job board, on this machine and for one test run. The sender's only way out leads
 * here whatever host a page names, so nothing reaches a real one.
 */
export interface Got {
  method: string;
  host: string;
  path: string;
  body: Buffer;
  type: string;
}
export type Answer =
  { status: number; headers?: Record<string, string>; body?: string } | 'cut' | 'silent';
export interface FormPage {
  fields: string;
  script: string;
  after: string;
  /** On the page, but not in the form. */
  outside?: string;
  /** Words on the button. */
  button?: string;
}
export const RECEIVED =
  '<h1>Application submitted</h1><p>Position: Tools Engineer</p><p>Confirmation number: LV-20417</p>';
export const MOVE = `<fieldset><legend>Are you open to relocation? ✱</legend>
<label><input type="radio" name="move" value="Yes" required> Yes</label>
<label><input type="radio" name="move" value="No"> No</label></fieldset>`;
const html = (
  p: FormPage,
) => `<!doctype html><title>Tools Engineer</title><body><h2>Tools Engineer</h2>
<form id="application-form" method="POST" enctype="multipart/form-data">
<label>Resume/CV ✱ <input type="file" name="resume" required></label>
<label>Full name ✱ <input type="text" name="name" required></label>
<label>Email ✱ <input type="email" name="email" required></label>
<label>LinkedIn URL <input type="text" name="urls[LinkedIn]"></label>
<label>Gender <select name="eeo[gender]"><option value="">Select...</option><option>Female</option><option>Male</option><option>Decline to self-identify</option></select></label>
${p.fields}<button type="submit">${p.button ?? 'Submit application'}</button>${p.after}</form>${p.outside ?? ''}<script>${p.script}</script></body>`;

export async function openEndpoint(dir: string, at = { host: '127.0.0.1', port: 0 }) {
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  const args = 'req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=endpoint.test'.split(' ');
  execFileSync('openssl', [...args, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const state = {
    got: [] as Got[],
    page: (_path: string): FormPage => ({ fields: MOVE, script: '', after: '' }),
    answer: { status: 200, body: RECEIVED } as Answer,
    onPost: () => {},
  };
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (p: Buffer) => parts.push(p));
    req.on('end', () => {
      const path = req.url!;
      state.got.push({
        method: req.method!,
        host: req.headers.host ?? '',
        path,
        body: Buffer.concat(parts),
        type: req.headers['content-type'] ?? '',
      });
      const type = { 'content-type': 'text/html; charset=utf-8' };
      if (req.method === 'POST') {
        state.onPost();
        if (state.answer === 'cut') return void req.socket.destroy();
        if (state.answer === 'silent') return;
        res.writeHead(state.answer.status, { ...type, ...state.answer.headers });
        return void res.end(state.answer.body ?? '');
      }
      res.writeHead(200, type);
      res.end(path.endsWith('/apply') ? html(state.page(path)) : RECEIVED);
    });
  });
  await new Promise<void>((r) => server.listen(at.port, at.host, r));
  const spki = new X509Certificate(readFileSync(cert)).publicKey.export({
    type: 'spki',
    format: 'der',
  });
  return Object.assign(state, {
    port: (server.address() as AddressInfo).port,
    /** What the sender needs to find it. */
    way: {
      dial: () => connect((server.address() as AddressInfo).port, '127.0.0.1'),
      key: createHash('sha256').update(spki).digest('base64'),
    },
    posts: () => state.got.filter((g) => g.method === 'POST'),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  });
}
export const parts = (g: Got) =>
  new Response(new Uint8Array(g.body), { headers: { 'content-type': g.type } }).formData();
