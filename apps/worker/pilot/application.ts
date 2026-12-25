import { assertExternalCapability } from '@wma/shared';
import { type Browser } from 'playwright';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { digest, type Lead } from './discovery';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const packet = z
  .object({ name: z.string().trim().min(1), email: z.string().email(), phone: z.string().min(1) })
  .strict();
export const grant = z
  .object({ revision: hash, packetHash: hash, formHash: hash, until: z.string().datetime() })
  .strict();
type Grant = z.infer<typeof grant>;
type Packet = z.infer<typeof packet>;
export function packetHash(data: Packet, pdf: Buffer) {
  return digest(JSON.stringify([data, digest(pdf)]));
}
export function save(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  });
}

// No untrusted script, background requests, redirects or third-party uploads.
// Inspect and submit the same static form. Any additional questions need a different adapter.
export async function apply(
  browser: Browser,
  dir: string,
  job: Lead,
  authorization?: { grant: Grant; data: Packet; pdf: Buffer },
) {
  const url = 'https://jobs.lever.co/' + job.slug + '/' + job.id + '/apply';
  if (
    job.ats !== 'lever' ||
    url !== job.url + '/apply' ||
    !job.titleMatch ||
    job.flags.length ||
    !job.description
  )
    return 'review';
  const base = join(dir, digest(job.url.toLowerCase()));
  if (existsSync(base + '.intent')) return 'already attempted';
  function valid() {
    if (!authorization) return false;
    const { grant: g, data, pdf } = authorization;
    const left = Date.parse(g.until) - Date.now();
    return (
      g.revision === job.revision &&
      g.packetHash === packetHash(data, pdf) &&
      left > 0 &&
      left <= 86400000
    );
  }
  if (authorization && !valid()) return 'changed or expired';
  assertExternalCapability('browser_action');
  const ctx = await browser.newContext({
    javaScriptEnabled: false,
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  let initial = true,
    armed = false,
    dispatched = false,
    ack = false;
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await ctx.route('**/*', async (route) => {
      const r = route.request();
      if (
        r.url() !== url ||
        !r.isNavigationRequest() ||
        r.frame() !== page.mainFrame() ||
        r.redirectedFrom()
      )
        return route.abort();
      if (initial && r.method() === 'GET') {
        initial = false;
        try {
          assertExternalCapability('external_read');
        } catch {
          return route.abort();
        }
        return route.fallback();
      }
      if (armed && r.method() === 'POST' && valid() && !dispatched) {
        try {
          assertExternalCapability('job_board_write');
        } catch {
          return route.abort();
        }
        dispatched = true;
        return route.fallback();
      }
      return route.abort();
    });
    const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
    if (response?.status() !== 200 || page.url() !== url) return 'review';
    const form = page.locator('form');
    if (
      (await form.count()) !== 1 ||
      ((await form.getAttribute('action')) !== url &&
        (await form.getAttribute('action')) !== new URL(url).pathname) ||
      (await form.getAttribute('method'))?.toLowerCase() !== 'post' ||
      (await form.getAttribute('enctype'))?.toLowerCase() !== 'multipart/form-data'
    )
      return 'review';
    if (
      await page
        .locator(
          'iframe, [form], [formaction], [formmethod], [formtarget], base, meta[http-equiv="refresh" i], [class*="captcha" i], [name*="captcha" i]',
        )
        .count()
    )
      return 'review';
    const body = await page.locator('body').innerText();
    if (
      !body.includes(job.title) ||
      /captcha|i agree|i certify|consent|attest|i acknowledge/i.test(body)
    )
      return 'review';
    const controls = [
      'input[name=name]:is([type=text],:not([type]))',
      'input[name=email][type=email]',
      'input[name=phone]:is([type=text],[type=tel])',
      'input[name=resume][type=file]',
      'button[type=submit]:not([name])',
    ];
    if ((await form.locator('input,textarea,select,button,object').count()) !== controls.length)
      return 'review';
    for (const selector of controls) {
      const el = form.locator(selector);
      if ((await el.count()) !== 1 || !(await el.isVisible()) || !(await el.isEnabled()))
        return 'review';
    }
    const formHash = digest(await response.body());
    if (!authorization) return { formHash, body };
    if (!valid() || authorization.grant.formHash !== formHash) return 'changed or expired';
    const { data, pdf } = authorization;
    await form.locator('[name=name]').fill(data.name);
    await form.locator('[name=email]').fill(data.email);
    await form.locator('[name=phone]').fill(data.phone);
    await form
      .locator('[name=resume]')
      .setInputFiles({ name: 'resume.pdf', mimeType: 'application/pdf', buffer: pdf });
    assertExternalCapability('job_board_write');
    if (!valid()) return 'changed or expired';
    save(base + '.intent', { url, grant: authorization.grant, at: new Date().toISOString() });
    armed = true;
    const [result] = await Promise.all([
      page.waitForResponse((r) => r.url() === url && r.request().method() === 'POST'),
      form.locator('button').click(),
    ]);
    await page.waitForLoadState('domcontentloaded');
    if (
      dispatched &&
      result.status() === 200 &&
      page.url() === url &&
      (await page.locator('form').count()) === 0
    ) {
      const text = (await page.locator('body').innerText()).trim();
      if (/^(application submitted!?|thank you for applying[.!]?)$/i.test(text)) {
        save(base + '.receipt', {
          url,
          title: job.title,
          employer: job.employer,
          at: new Date().toISOString(),
          text,
          revision: job.revision,
        });
        ack = true;
      }
    }
    return ack ? 'acknowledged' : 'uncertain';
  } catch {
    return existsSync(base + '.intent') ? 'uncertain' : 'review';
  } finally {
    await ctx.close();
  }
}
