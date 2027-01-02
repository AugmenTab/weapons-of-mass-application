import { LINKS } from '@wma/shared/research';
import { attr, blocksText, type Block, elements, type El, isEl, isText, parseHtml } from '../html';

/**
 * The words of a page for somebody who wants to know what an organization says about itself.
 *
 * `pageText` is made for another question: whether a link or a sentence is really shown, where a
 * hidden word may be a trick, so it leaves out whatever a script or a style might hide. For research
 * that loses whole pages that fade in or unfold. Here the page's words count wherever it keeps them.
 * Nothing found this way can vouch for a link, a board or an application.
 */
const SKIP =
  /^(?:script|style|noscript|template|head|svg|canvas|iframe|object|video|audio|select|option|datalist|textarea|button|nav|dialog|form)$/;
const BLOCK =
  /^(?:address|article|aside|blockquote|body|caption|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|h[1-6]|header|hr|li|main|ol|p|pre|section|summary|table|tbody|tfoot|thead|tr|ul)$/;
const ROLE = /^(?:navigation|menu|menubar|search|dialog|alertdialog)$/;

/** A part that a script puts in its place once the page is there. */
const streamed = (el: El) => attr(el, 'hidden') !== null && /^S:/.test(attr(el, 'id') ?? '');
const left = (el: El): boolean => {
  if (SKIP.test(el.tagName) || ROLE.test(attr(el, 'role') ?? '')) return true;
  if (attr(el, 'hidden') !== null) return !streamed(el);
  if (/display:\s*none/i.test(attr(el, 'style') ?? '')) return true;
  // Marks that lead to a footnote stand in the middle of sentences.
  return el.tagName === 'sup' && /\breference\b/.test(attr(el, 'class') ?? '');
};

export function researchText(html: string): string | null {
  const doc = parseHtml(html);
  if (!doc) return null;
  const out: Block[] = [];
  const links = new Set<string>();
  let text = '';
  let heading = false;
  const end = () => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (/[\p{L}\p{N}]/u.test(t)) out.push({ heading, text: t.replace(/^#+\s*/, '') });
    text = '';
    heading = false;
  };
  const visit = (n: (typeof doc)['childNodes'][number], inRow: boolean): void => {
    if (isText(n)) {
      text += n.value;
      return;
    }
    if (!isEl(n) || left(n)) return;
    if (n.tagName === 'a') {
      const to = /^https?:\/\/([a-z0-9.-]+)(?=[:/?#]|$)/i.exec((attr(n, 'href') ?? '').trim());
      if (to) links.add(to[1]!.toLowerCase().replace(/^www\./, ''));
    }
    if (n.tagName === 'br') {
      text += ' ';
      return;
    }
    // The cells of a row say something only together.
    const cell = n.tagName === 'td' || n.tagName === 'th';
    const block = !inRow && BLOCK.test(n.tagName);
    if (block) end();
    if (cell && text.trim()) text += ' | ';
    if (/^h[1-6]$/.test(n.tagName)) heading = true;
    for (const c of n.childNodes) visit(c, inRow || n.tagName === 'tr');
    if (inRow && !cell && BLOCK.test(n.tagName)) text += ' ';
    if (block) end();
  };
  // Where a page marks its main part, the rest is its frame, but for parts that come later.
  const all = elements(doc);
  const main = all.filter((e) => e.tagName === 'main' || attr(e, 'role') === 'main');
  const parts = main.length ? all.filter((e) => main.includes(e) || streamed(e)) : [];
  const inside = new Set(parts.flatMap(elements));
  const from = parts.filter((p) => !inside.has(p));
  for (const n of from.length ? from : doc.childNodes)
    visit(n as (typeof doc)['childNodes'][number], false);
  end();
  // An article seldom spells out the address of whom it is about, but it links there.
  if (out.length && links.size)
    out.push({ heading: false, text: `${LINKS}${[...links].sort().slice(0, 200).join(' ')}]` });
  return blocksText(out);
}
