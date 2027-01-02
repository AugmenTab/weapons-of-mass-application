/**
 * Local PDF rendering with pdf-lib and the bundled DejaVu fonts (embedded and subset): real,
 * searchable text, US Letter, no remote assets, no scripts, no form fields. Three templates:
 * employment history, the work-search log and private commercial history.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { CATEGORY_LABEL, type EmploymentMetrics, type ReportData } from '@wma/shared';
import { logRow, publicRow, publicWarnings, TYPE_TITLE, type PublicRow } from './project';

const require = createRequire(import.meta.url);
const FONT_REGULAR = readFileSync(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
const FONT_BOLD = readFileSync(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf'));

const PAGE: [number, number] = [612, 792];
const MARGIN = { top: 54, bottom: 54, left: 54, right: 54 };
const INK = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.38, 0.38, 0.38);
const RULE = rgb(0.75, 0.75, 0.75);

const dayFmt = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
export const showDay = (d: string | null) =>
  d ? dayFmt.format(new Date(`${d}T00:00:00Z`)) : 'Date unknown';
const showRange = (a: string, b: string) =>
  a === b ? showDay(a) : `${showDay(a)} – ${showDay(b)}`;

interface Column<R = PublicRow> {
  title: string;
  width: number;
  get: (r: R) => string;
}

class Layout {
  doc!: PDFDocument;
  regular!: PDFFont;
  bold!: PDFFont;
  page!: PDFPage;
  size = PAGE;
  get width() {
    return this.size[0] - MARGIN.left - MARGIN.right;
  }
  y = 0;
  pages: PDFPage[] = [];
  replaced = 0;
  private supported = new Set<number>();
  /** Lines repeated at the top of every continuation page. */
  continuation: string[] = [];
  draftLabel: string | null = null;

  static async create(
    title: string,
    generatedAt: Date,
    draftLabel: string | null = null,
    landscape = false,
  ): Promise<Layout> {
    const l = new Layout();
    if (landscape) l.size = [PAGE[1], PAGE[0]];
    l.draftLabel = draftLabel;
    l.doc = await PDFDocument.create();
    l.doc.registerFontkit(fontkit);
    l.regular = await l.doc.embedFont(FONT_REGULAR, { subset: true });
    l.bold = await l.doc.embedFont(FONT_BOLD, { subset: true });
    l.supported = new Set(l.regular.getCharacterSet());
    l.doc.setTitle(title);
    // Nothing in the file says what made it.
    l.doc.setCreator('');
    l.doc.setProducer('');
    l.doc.setCreationDate(generatedAt);
    l.doc.setModificationDate(generatedAt);
    l.doc.setKeywords([]);
    l.doc.setSubject('');
    l.doc.setAuthor('');
    l.newPage(false);
    return l;
  }

  /** Replaces characters the embedded font cannot show (never drops them silently). */
  clean(text: string): string {
    let out = '';
    for (const ch of text.replace(/[\r\n\t]+/g, ' ')) {
      const cp = ch.codePointAt(0)!;
      if (cp < 32) continue;
      if (this.supported.has(cp)) out += ch;
      else {
        out += '?';
        this.replaced++;
      }
    }
    return out;
  }

  newPage(continued = true) {
    this.page = this.doc.addPage(this.size);
    this.pages.push(this.page);
    this.y = this.size[1] - MARGIN.top;
    if (this.draftLabel) {
      this.text(this.draftLabel, { size: 9, font: this.bold, color: rgb(0.6, 0.1, 0.05) });
    }
    if (continued) {
      for (const line of this.continuation) this.text(line, { size: 9, color: MUTED });
      this.gap(4);
    }
  }

  ensure(height: number) {
    if (this.y - height < MARGIN.bottom + 18) this.newPage();
  }

  gap(n: number) {
    this.y -= n;
  }

  /** Splits text into lines that fit, breaking long unbroken strings (links) by character. */
  wrap(raw: string, width: number, size: number, font = this.regular): string[] {
    const text = this.clean(raw);
    if (!text) return [''];
    const words = text.split(' ');
    const lines: string[] = [];
    let cur = '';
    const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width;
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (fits(next)) {
        cur = next;
        continue;
      }
      if (cur) lines.push(cur);
      if (fits(w)) {
        cur = w;
        continue;
      }
      let piece = '';
      for (const ch of w) {
        if (fits(piece + ch)) piece += ch;
        else {
          lines.push(piece);
          piece = ch;
        }
      }
      cur = piece;
    }
    if (cur) lines.push(cur);
    return lines;
  }

  text(
    raw: string,
    opts: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; indent?: number } = {},
  ) {
    const size = opts.size ?? 10;
    const font = opts.font ?? this.regular;
    const indent = opts.indent ?? 0;
    for (const line of this.wrap(raw, this.width - indent, size, font)) {
      this.ensure(size * 1.35);
      this.page.drawText(line, {
        x: MARGIN.left + indent,
        y: this.y - size,
        size,
        font,
        color: opts.color ?? INK,
      });
      this.y -= size * 1.35;
    }
  }

  heading(raw: string, size = 13) {
    this.ensure(size * 2.4);
    this.gap(size * 0.5);
    this.text(raw, { size, font: this.bold });
    this.gap(2);
  }

  rule() {
    this.ensure(6);
    this.page.drawLine({
      start: { x: MARGIN.left, y: this.y },
      end: { x: MARGIN.left + this.width, y: this.y },
      thickness: 0.5,
      color: RULE,
    });
    this.gap(5);
  }

  table<R>(cols: Column<R>[], rows: R[], size = 8.5, empty = '—') {
    const total = cols.reduce((a, c) => a + c.width, 0);
    const widths = cols.map((c) => (c.width / total) * this.width);
    const lineH = size * 1.3;
    const drawHeader = () => {
      this.ensure(lineH * 2);
      let x = MARGIN.left;
      cols.forEach((c, i) => {
        this.page.drawText(this.clean(c.title), {
          x: x + 2,
          y: this.y - size,
          size,
          font: this.bold,
          color: INK,
        });
        x += widths[i]!;
      });
      this.y -= lineH + 2;
      this.rule();
    };
    drawHeader();
    for (const r of rows) {
      const cells = cols.map((c, i) =>
        (c.get(r) || empty).split('\n').flatMap((t) => this.wrap(t, widths[i]! - 4, size)),
      );
      const height = Math.max(...cells.map((l) => l.length)) * lineH + 3;
      if (this.y - height < MARGIN.bottom + 18) {
        this.newPage();
        drawHeader();
      }
      let x = MARGIN.left;
      cells.forEach((lines, i) => {
        lines.forEach((line, j) => {
          this.page.drawText(line, {
            x: x + 2,
            y: this.y - size - j * lineH,
            size,
            font: this.regular,
            color: INK,
          });
        });
        x += widths[i]!;
      });
      this.y -= height;
      this.page.drawLine({
        start: { x: MARGIN.left, y: this.y + 1 },
        end: { x: MARGIN.left + this.width, y: this.y + 1 },
        thickness: 0.3,
        color: RULE,
      });
    }
  }

  /** A labeled field with room to complete it by hand when empty. */
  field(label: string, value: string | null, width: number, x: number, size = 9) {
    this.page.drawText(this.clean(label), {
      x,
      y: this.y - 7,
      size: 6.5,
      font: this.regular,
      color: MUTED,
    });
    const lines = this.wrap(value ?? '', width - 4, size).slice(0, 3);
    lines.forEach((line, j) => {
      this.page.drawText(line, {
        x: x + 1,
        y: this.y - 9 - size - j * size * 1.25,
        size,
        font: this.regular,
        color: INK,
      });
    });
    const bottom = this.y - 12 - size - (Math.max(lines.length, 1) - 1) * size * 1.25 - 2;
    this.page.drawLine({
      start: { x, y: bottom },
      end: { x: x + width - 6, y: bottom },
      thickness: 0.4,
      color: RULE,
    });
    return this.y - bottom;
  }

  async finish(footer: string): Promise<Uint8Array> {
    if (this.replaced > 0) {
      const n = this.replaced;
      this.gap(6);
      this.text(
        `${n} character${n === 1 ? '' : 's'} could not be shown in this document's font and ${n === 1 ? 'appears' : 'appear'} as "?". The stored record is unchanged; the CSV and JSON files keep the original text.`,
        { size: 8, color: MUTED },
      );
    }
    const n = this.pages.length;
    this.pages.forEach((p, i) => {
      const text = this.clean(`${footer} · Page ${i + 1} of ${n}`);
      p.drawText(text, {
        x: MARGIN.left,
        y: MARGIN.bottom - 24,
        size: 7.5,
        font: this.regular,
        color: MUTED,
      });
    });
    return this.doc.save({ useObjectStreams: false });
  }
}

const EMP_METRICS: Array<[keyof EmploymentMetrics, string]> = [
  ['submitted', 'Applications submitted'],
  ['supplemental', 'supplemental'],
  ['with_receipt', 'with an accessible receipt'],
  ['interviews', 'Interviews completed'],
  ['employer_contacts', 'Employer contacts'],
  ['job_fairs', 'Job fairs'],
  ['other_actions', 'Other actions'],
  ['failed', 'Failed attempts'],
  ['unconfirmed', 'Unconfirmed attempts'],
  ['confirmations', 'Confirmations received'],
  ['invitations', 'Interview invitations'],
  ['rejections', 'Rejections'],
  ['offers', 'Offers'],
];

const metricsLine = (m: EmploymentMetrics) =>
  EMP_METRICS.filter(([k]) => m[k] > 0 || k === 'submitted')
    .map(([k, label]) => `${label}: ${m[k]}`)
    .join(' · ');

function header(l: Layout, data: ReportData, subtitle: string) {
  l.heading(TYPE_TITLE[data.type]!, 16);
  l.text(subtitle, { size: 10 });
  const notes = publicWarnings(data);
  if (notes.length) {
    l.gap(4);
    l.text('Notes', { size: 9, font: l.bold });
    for (const w of notes) l.text(`• ${w.message}`, { size: 8.5, indent: 6 });
  }
  l.rule();
}

const INCOMPLETE_BANNER =
  'DRAFT — INCOMPLETE. See the notes on the first page. Review before any use.';

const EMP_COLUMNS: Column[] = [
  {
    title: 'Date',
    width: 13,
    get: (r) => `${showDay(r.date)}${r.time ? ` ${r.time}` : r.date ? ' (time unknown)' : ''}`,
  },
  { title: 'Action', width: 13, get: (r) => r.action },
  {
    title: 'Employer · role',
    width: 23,
    get: (r) => [r.organization, r.title].filter(Boolean).join(' · '),
  },
  { title: 'Address', width: 16, get: (r) => r.address ?? '' },
  { title: 'Method', width: 8, get: (r) => r.method ?? '' },
  { title: 'Result', width: 11, get: (r) => r.result ?? '' },
  {
    title: 'Evidence',
    width: 10,
    get: (r) =>
      r.receipt === 'available'
        ? 'Receipt'
        : r.receipt === 'unavailable'
          ? 'Receipt missing'
          : r.evidence_files
            ? `${r.evidence_files} file(s)`
            : 'None',
  },
];

async function employmentPdf(data: ReportData): Promise<{ bytes: Uint8Array; replaced: number }> {
  const l = await Layout.create(
    `${TYPE_TITLE.employment} ${data.range.start} to ${data.range.end}`,
    new Date(data.generated_at),
    data.incomplete ? INCOMPLETE_BANNER : null,
  );
  const rows = data.rows.map((r) => publicRow('employment', r, false));
  header(
    l,
    data,
    `${showRange(data.range.start, data.range.end)}${data.range.label ? ` (${data.range.label})` : ''}`,
  );
  l.continuation = [`${TYPE_TITLE.employment}: ${showRange(data.range.start, data.range.end)}`];
  l.text(metricsLine(data.employment!), { size: 9.5 });
  if (rows.length) l.table(EMP_COLUMNS, rows);
  else l.text('Nothing recorded in this period.', { size: 9, color: MUTED });
  if (data.later.length) {
    l.heading('Later, outside this period (shown for context, not counted)', 11.5);
    l.table(
      EMP_COLUMNS,
      data.later.map((r) => publicRow('employment', r, false)),
    );
  }
  const bytes = await l.finish(
    `${TYPE_TITLE.employment} · ${showRange(data.range.start, data.range.end)}`,
  );
  return { bytes, replaced: l.replaced };
}

type LogRow = ReturnType<typeof logRow>;
const lines = (parts: Array<string | null | false>) => parts.filter(Boolean).join('\n');
const LOG_COLUMNS: Column<LogRow>[] = [
  { title: 'Date', width: 10, get: (r) => r.date },
  { title: 'Activity', width: 14, get: (r) => r.activity },
  { title: 'Type of Job', width: 19, get: (r) => r.job },
  { title: 'Employer/Service/Agency', width: 28, get: (r) => lines(r.employer) },
  { title: 'Contact', width: 19, get: (r) => lines(r.contact) },
  { title: 'Result', width: 10, get: (r) => r.result },
];

/**
 * The work-search log holds what the agency's own form asks for and nothing else: no notes, no
 * draft label, no word on how it was made. Two boxes can be typed in and saved with the file: the
 * Social Security number, which WoMA never has, and the number of required searches.
 */
async function weeklyPdf(data: ReportData): Promise<{ bytes: Uint8Array; replaced: number }> {
  const l = await Layout.create(TYPE_TITLE.weekly!, new Date(data.generated_at), null, true);
  const us = (d: string) => `${d.slice(5, 7)}/${d.slice(8)}/${d.slice(0, 4)}`;
  const week = `${us(data.range.start)} to ${us(data.range.end)}`;
  const name = data.claimant_name ?? '';
  const form = l.doc.getForm();
  const half = l.width / 2;
  const cell = (label: string, x: number, value: string | null, box?: string, max = 0) => {
    const text = `${label}:`;
    l.page.drawText(text, { x, y: l.y - 11, size: 9.5, font: l.bold, color: INK });
    const from = x + l.bold.widthOfTextAtSize(text, 9.5) + 5;
    if (box) {
      const f = form.createTextField(box);
      f.setMaxLength(max);
      if (value) f.setText(value);
      f.addToPage(l.page, {
        x: from,
        y: l.y - 16,
        width: max * 7 + 10,
        height: 16,
        borderWidth: 0.5,
        borderColor: MUTED,
        backgroundColor: rgb(1, 1, 1),
      });
      f.setFontSize(10);
    } else {
      const fit = l.wrap(value ?? '', x + half - from - 4, 9.5)[0]!;
      l.page.drawText(fit, { x: from, y: l.y - 11, size: 9.5, font: l.regular, color: INK });
    }
  };
  l.continuation = [`Name: ${name}    Week of: ${week}`];
  l.heading(TYPE_TITLE.weekly!, 14);
  l.gap(4);
  cell('Name', MARGIN.left, name);
  cell('Week of', MARGIN.left + half, week);
  l.gap(24);
  cell('Social Security #', MARGIN.left, null, 'Social Security Number', 11);
  const asked = data.requirement ?? data.weeks[0]?.requirement;
  cell(
    'Number of Required Searches',
    MARGIN.left + half,
    asked?.status === 'value' ? String(asked.value) : null,
    'Number of Required Searches',
    3,
  );
  l.gap(28);
  l.table(LOG_COLUMNS, data.rows.map(logRow), 8.5, '');
  return { bytes: await l.doc.save({ useObjectStreams: false }), replaced: l.replaced };
}

const COM_COLUMNS = (terms: boolean): Column[] => [
  { title: 'Date', width: 13, get: (r) => showDay(r.date) },
  { title: 'Action', width: 16, get: (r) => r.action },
  { title: 'Counterparty', width: 16, get: (r) => r.organization ?? '' },
  { title: 'Opportunity', width: 22, get: (r) => r.title ?? '' },
  { title: 'Result', width: 11, get: (r) => r.result ?? '' },
  ...(terms
    ? [
        {
          title: 'Terms or payment',
          width: 18,
          get: (r: PublicRow) =>
            r.terms
              ? `${r.terms.amount} ${r.terms.currency} ${r.terms.basis.replace('_', ' ')}`
              : '',
        },
      ]
    : []),
];

async function commercialPdf(data: ReportData): Promise<{ bytes: Uint8Array; replaced: number }> {
  const l = await Layout.create(
    `${TYPE_TITLE.commercial} ${data.range.start} to ${data.range.end}`,
    new Date(data.generated_at),
  );
  const terms = !!data.include_terms;
  header(
    l,
    data,
    `${showRange(data.range.start, data.range.end)}${terms ? ' · includes terms and payment observations' : ' · amounts not included'}`,
  );
  l.continuation = [`${TYPE_TITLE.commercial}: ${showRange(data.range.start, data.range.end)}`];
  const m = data.commercial!;
  l.text(`${m.events} events across ${m.opportunities} opportunities.`, { size: 10 });
  l.text(
    Object.entries(m.by_category)
      .map(([k, n]) => `${CATEGORY_LABEL[k] ?? k}: ${n}`)
      .join(' · '),
    { size: 9 },
  );
  if (terms && m.payments_by_currency) {
    const pays = Object.entries(m.payments_by_currency);
    l.text(
      `Payment observations by currency (never added across currencies): ${pays.length ? pays.map(([c, a]) => `${a} ${c}`).join(' · ') : 'none'}`,
      { size: 9 },
    );
  }
  l.gap(4);
  l.table(
    COM_COLUMNS(terms),
    data.rows.map((r) => publicRow('commercial', r, terms)),
  );
  const bytes = await l.finish(
    `${TYPE_TITLE.commercial} · ${showRange(data.range.start, data.range.end)}`,
  );
  return { bytes, replaced: l.replaced };
}

export async function renderPdf(
  data: ReportData,
): Promise<{ bytes: Uint8Array; replaced: number }> {
  switch (data.type) {
    case 'employment':
      return employmentPdf(data);
    case 'weekly':
      return weeklyPdf(data);
    case 'commercial':
      return commercialPdf(data);
  }
}
