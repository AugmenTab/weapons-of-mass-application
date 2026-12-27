import { parse, type DefaultTreeAdapterTypes as T } from 'parse5';

/** Reading HTML by its parsed structure: what a page shows, and what belongs together in it. */

export type El = T.Element;
type Node = T.ChildNode;
const isEl = (n: Node | T.ParentNode | null): n is El => n !== null && 'tagName' in n;
const isText = (n: Node): n is T.TextNode => n.nodeName === '#text';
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
const texts = (from: T.ParentNode): string[] =>
  from.childNodes.flatMap((n) =>
    isText(n) ? [n.value] : isEl(n) && !CODE.has(n.tagName) ? texts(n) : [],
  );
export const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
/** The words directly in an element, not those of elements in it. */
export const ownText = (el: El) =>
  el.childNodes
    .filter(isText)
    .map((n) => n.value)
    .join(' ');
/** All words of a part, shown or not. */
export const allText = (from: T.ParentNode) => flat(texts(from).join(' '));

const BLOCK = new Set(
  'address article aside blockquote body caption center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html legend li main menu nav ol p pre search section summary table tbody td tfoot th thead tr ul'.split(
    ' ',
  ),
);
const HEADING = /^(?:h[1-6]|th|dt|caption|legend|summary)$/;
/** What they hold is entered, chosen, struck out or drawn, and is not said by the page. */
const NOT_SAID =
  /^(?:textarea|select|option|datalist|button|iframe|object|video|audio|canvas|svg|math|del|s|strike|noframes|noembed|title|xmp)$/;
const HIDING_CLASS =
  /^(?:(?:is-|u-)?hidden|hide|invisible|(?:sr|screen-reader)-only|visually-?hidden|screen-reader(?:-text)?|d-none|display-none|collapsed?)$/i;
const HIDING_STYLE =
  /visibility:(?:hidden|collapse)|content-visibility:|opacity:0?\.?0*(?:;|!|%|$)|(?:font-size|width|height):0|clip(?:-path)?:|text-indent:-|(?:left|top|right|bottom|margin[a-z-]*):-\d{2,}|scale\(0|color:transparent|text-decoration[a-z-]*:[^;]*line-through/i;

/** `no`: not on the page. `maybe`: written so that it may not be seen, which only a browser knows. */
function shown(el: El): 'yes' | 'no' | 'maybe' {
  const style = (attr(el, 'style') ?? '').replace(/\/\*[\s\S]*?\*\/|\s+/g, '');
  if (attr(el, 'hidden') !== null || /display:none/i.test(style)) return 'no';
  if (el.tagName === 'dialog' && attr(el, 'open') === null) return 'no';
  const parent = parentOf(el);
  const folded =
    parent?.tagName === 'details' && attr(parent, 'open') === null && el.tagName !== 'summary';
  const classes = (attr(el, 'class') ?? '').split(/\s+/);
  return folded ||
    NOT_SAID.test(el.tagName) ||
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
export const NOT_SHOWN = '[not shown]';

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
  const visit = (n: Node, inHeading: boolean): void => {
    if (isText(n)) {
      heading = inHeading;
      text += n.value.replace(/\u2028/g, ' ');
      return;
    }
    if (!isEl(n) || CODE.has(n.tagName)) return;
    if (n.tagName === 'br') {
      text += '\u2028';
      return;
    }
    const block = BLOCK.has(n.tagName);
    const seen = shown(n);
    if (block) end();
    if (seen !== 'yes') {
      // A paragraph that is not on the page leaves nothing. Part of one leaves its mark.
      if ((seen === 'maybe' || !block) && /[\p{L}\p{N}]/u.test(allText(n)))
        text += ` ${NOT_SHOWN} `;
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
