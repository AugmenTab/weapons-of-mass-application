import { parse, type DefaultTreeAdapterTypes as T } from 'parse5';

/** Reading HTML by its parsed structure: what a page shows, and what belongs together in it. */

export type El = T.Element;
type Node = T.ChildNode;
export const isEl = (n: Node | T.ParentNode | null): n is El => n !== null && 'tagName' in n;
export const isText = (n: Node): n is T.TextNode => n.nodeName === '#text';
export const attr = (el: El, name: string): string | null =>
  el.attrs.find((a) => a.name === name)?.value ?? null;
export const parentOf = (el: El): El | null => (isEl(el.parentNode) ? el.parentNode : null);

/** Nested deeper than any page a person wrote. */
const DEEPEST = 200;
/** Null for a page that is nested too deeply to be read. */
export function parseHtml(html: string): T.Document | null {
  const doc = parse(html);
  let level: T.ParentNode[] = [doc];
  for (let depth = 0; level.length; depth++) {
    if (depth > DEEPEST) return null;
    level = level.flatMap((n) => n.childNodes.filter(isEl));
  }
  return doc;
}

/** Never part of what a page says. */
const CODE = new Set(['script', 'style', 'template', 'noscript', 'head']);
/** Every element in the order of the page, without code. */
export function elements(from: T.ParentNode): El[] {
  return from.childNodes.flatMap((n) =>
    isEl(n) && !CODE.has(n.tagName) ? [n, ...elements(n)] : [],
  );
}
export const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
/** The words directly in an element, not those of elements in it. */
export const ownText = (el: El) => el.childNodes.filter(isText).map(saidBy).join(' ');
const BLOCK = new Set(
  'address article aside blockquote body caption center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html legend li main menu nav ol p pre search section summary table tbody td tfoot th thead tr ul'.split(
    ' ',
  ),
);
/** Without characters that take no room, so a word goes on across them. */
const plain = (s: string) => s.replace(/\p{Default_Ignorable_Code_Point}/gu, '');
const saidBy = (n: T.TextNode) => plain(n.value);
/** What an attribute that people read says. Never for an address, a name or a number. */
export const spoken = (el: El, name: string) => flat(plain(attr(el, name) ?? ''));
type Seen = 'yes' | 'no' | 'maybe';
/** What people may read or hear of an element beside its words. */
export const SPOKEN = ['title', 'alt', 'aria-label', 'aria-description', 'placeholder', 'value'];
/** Which of these stand among the words, in the order of the page. */
type Voiced = 'none' | 'pictures' | 'all';
interface Way {
  /** After each piece. */
  between: '' | ' ';
  /** What is left out. */
  leave: readonly Seen[];
  voiced: Voiced;
}
const voice = (el: El, voiced: Voiced): string => {
  if (voiced === 'none' || (voiced === 'pictures' && el.tagName !== 'img')) return '';
  const names = voiced === 'pictures' ? ['alt'] : SPOKEN;
  return names.map((a) => spoken(el, a)).join(voiced === 'pictures' ? '' : ' ');
};
const joined = (from: T.ParentNode, way: Way): string =>
  from.childNodes
    .map((n) => {
      if (way.leave.length && way.leave.includes(seen(n))) return '';
      if (isText(n)) return saidBy(n) + way.between;
      if (!isEl(n) || CODE.has(n.tagName)) return '';
      const said = voice(n, way.voiced);
      const inside = (said && said + way.between) + joined(n, way);
      return n.tagName === 'br' || BLOCK.has(n.tagName) ? ` ${inside} ` : inside;
    })
    .join('');
/** All words of a part, shown or not. A word goes on where only its look changes. */
export const allText = (from: T.ParentNode) =>
  flat(joined(from, { between: '', leave: [], voiced: 'none' }));
/**
 * The ways to read a part: with everything in it, without what is hidden, and without what may be.
 * A sign counts if any of them has it, because hidden words must neither hide nor break it up.
 */
export const readings = (
  from: T.ParentNode,
  between: '' | ' ' = '',
  voiced: Voiced = 'none',
): string[] => {
  const ways: Seen[][] = [[], ['no'], ['no', 'maybe']];
  return [...new Set(ways.map((leave) => flat(joined(from, { between, leave, voiced }))))];
};
const HEADING = /^(?:h[1-6]|th|dt|caption|legend|summary)$/;
/** What they hold is entered, chosen, struck out or drawn, and is not said by the page. */
const NOT_SAID =
  /^(?:textarea|select|option|datalist|button|iframe|object|video|audio|canvas|svg|math|meter|progress|rp|del|s|strike|noframes|noembed|title|xmp)$/;
const HIDING_CLASS =
  /^(?:(?:is-|u-)?hidden|hide|invisible|(?:sr|screen-reader)-only|visually-?hidden|screen-reader(?:-text)?|d-none|display-none|collapsed?)$/i;
const HIDING_STYLE =
  /visibility:(?:hidden|collapse)|content-visibility:|opacity:0?\.?0*(?:;|!|%|$)|(?:font-size|width|height):0|clip(?:-path)?:|text-indent:-|(?:left|top|right|bottom|margin[a-z-]*):-\d{2,}|scale\(0|color:transparent|text-decoration[a-z-]*:[^;]*line-through/i;

/** Looked up once for each element, however many children ask. */
const summaries = new WeakMap<El, Node | null>();
function summaryOf(details: El): Node | null {
  const known = summaries.get(details);
  if (known !== undefined) return known;
  const first = details.childNodes.find((c) => isEl(c) && c.tagName === 'summary') ?? null;
  summaries.set(details, first);
  return first;
}
/** `no`: not on the page. `maybe`: written so that it may not be seen, which only a browser knows. */
function seen(n: Node): Seen {
  const known = states.get(n);
  if (known) return known;
  const state = look(n);
  states.set(n, state);
  return state;
}
const states = new WeakMap<Node, Seen>();
function look(n: Node): Seen {
  const up = n.parentNode;
  // Folded away, only its first summary is seen. Words directly in it are not.
  if (isEl(up) && up.tagName === 'details' && attr(up, 'open') === null) {
    if (n !== summaryOf(up)) return 'maybe';
  }
  return isEl(n) ? shown(n) : 'yes';
}
function shown(el: El): Seen {
  const style = (attr(el, 'style') ?? '').replace(/\/\*[\s\S]*?\*\/|\s+/g, '');
  if (attr(el, 'hidden') !== null || /display:none/i.test(style)) return 'no';
  if (el.tagName === 'dialog' && attr(el, 'open') === null) return 'no';
  const classes = (attr(el, 'class') ?? '').split(/\s+/);
  return NOT_SAID.test(el.tagName) ||
    attr(el, 'aria-hidden')?.toLowerCase() === 'true' ||
    attr(el, 'popover') !== null ||
    HIDING_STYLE.test(style) ||
    classes.some((c) => HIDING_CLASS.test(c))
    ? 'maybe'
    : 'yes';
}

export interface Block {
  heading: boolean;
  /** One paragraph. A line break inside it is a new line, and does not end what it says. */
  text: string;
}
export const NOT_SHOWN = '[unseen]';

/**
 * What a page shows, by paragraph. In the place of words that may not be seen stands a mark, so that
 * what is around them is not taken for one sentence. `link` may put something else for a link.
 */
export function shownBlocks(doc: T.ParentNode, link?: (a: El) => string): Block[] {
  const out: Block[] = [];
  let text = '';
  let heading = false;
  const end = () => {
    const t = text
      .replace(/[^\S\u2028]+/g, ' ')
      .replace(/ ?\u2028 ?/g, '\n')
      .replace(/\n{2,}/g, '\n')
      .replace(/^(?:\s|#)+|\s+$/g, '');
    if (t) out.push({ heading, text: t });
    text = '';
  };
  const mark = (unseen: string) => {
    if (/[\p{L}\p{N}]/u.test(unseen)) text += ` ${NOT_SHOWN} `;
  };
  const visit = (n: Node, inHeading: boolean): void => {
    if (isText(n)) {
      if (seen(n) !== 'yes') return mark(saidBy(n));
      heading = inHeading;
      text += saidBy(n).replace(/\u2028/g, ' ');
      return;
    }
    if (!isEl(n) || CODE.has(n.tagName)) return;
    if (n.tagName === 'br') {
      text += '\u2028';
      return;
    }
    const block = BLOCK.has(n.tagName);
    const state = seen(n);
    if (block) end();
    // A paragraph that is not on the page leaves nothing. Part of one leaves its mark, and so does
    // a picture that says something.
    if (n.tagName === 'img') mark(spoken(n, 'alt'));
    else if (state !== 'yes') {
      if (state === 'maybe' || !block) mark(allText(n));
    } else if (link && n.tagName === 'a') {
      heading = inHeading;
      text += link(n);
    } else for (const c of n.childNodes) visit(c, inHeading || HEADING.test(n.tagName));
    if (block) end();
  };
  for (const n of doc.childNodes) visit(n, false);
  end();
  return out;
}
export const blocksText = (blocks: readonly Block[]) =>
  blocks.map((b) => (b.heading ? `# ${b.text}` : b.text)).join('\n\n');
