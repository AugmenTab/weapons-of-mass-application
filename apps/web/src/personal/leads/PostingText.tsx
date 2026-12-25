import { useEffect, useMemo, useRef } from 'react';
import type { Range } from '@wma/shared/evaluation';

/**
 * Text boxes show every line ending as one character. Offsets in a posting count the stored text,
 * so both directions go through here.
 */
export function shownText(stored: string) {
  const shown = stored.replace(/\r\n?/g, '\n');
  /** Where, in the shown text, a line ending is one character shorter than in the stored text. */
  const pairs: number[] = [];
  for (let i = stored.indexOf('\r\n'); i >= 0; i = stored.indexOf('\r\n', i + 2)) {
    pairs.push(i - pairs.length);
  }
  const before = (at: number) => {
    let [lo, hi] = [0, pairs.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[mid]! < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return {
    shown,
    toStored: (at: number) => at + before(at),
    toShown: (at: number) => {
      let n = at;
      // Each earlier pair took one character away.
      while (n > 0 && n + before(n) > at) n--;
      return n;
    },
  };
}

/** The range without the spaces around it, or null when nothing else is selected. */
export function trimmed(text: string, r: Range): Range | null {
  const words = text.slice(r.start, r.end);
  const start = r.start + (words.length - words.trimStart().length);
  const end = start + words.trim().length;
  return end > start ? { start, end } : null;
}

/**
 * The posting in a text box that refuses every edit, so words can be selected with the mouse or the
 * keyboard. A box marked `readonly` has no caret in Chrome, and the arrow keys do nothing there.
 * What is already accounted for is marked behind it.
 */
export function PostingText({
  text,
  cited,
  aside,
  show,
  help,
  onSelect,
}: {
  text: string;
  /** The id of the text that explains how to select. */
  help: string;
  cited: readonly Range[];
  aside: readonly Range[];
  /** Selects these words, once per new object. */
  show: Range | null;
  onSelect: (r: Range | null, problem?: string) => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const map = useMemo(() => shownText(text), [text]);
  const parts = useMemo(() => {
    const cuts = new Set([0, text.length]);
    for (const r of [...cited, ...aside]) cuts.add(r.start).add(r.end);
    const at = [...cuts].sort((a, b) => a - b);
    const inside = (list: readonly Range[], start: number) =>
      list.some((r) => r.start <= start && start < r.end);
    return at.slice(0, -1).map((start, i) => ({
      text: shownText(text.slice(start, at[i + 1])).shown,
      kind: inside(cited, start) ? 'cited' : inside(aside, start) ? 'aside' : undefined,
    }));
  }, [text, cited, aside]);
  useEffect(() => {
    const el = box.current;
    const refuse = (e: Event) => e.preventDefault();
    el?.addEventListener('beforeinput', refuse);
    return () => el?.removeEventListener('beforeinput', refuse);
  }, []);
  useEffect(() => {
    if (!show || !box.current) return;
    box.current.focus();
    box.current.setSelectionRange(map.toShown(show.start), map.toShown(show.end));
  }, [show, map]);
  return (
    <div className="posting">
      <div className="posting-marks" aria-hidden="true">
        {parts.map((p, i) =>
          p.kind ? <mark key={i} className={p.kind} children={p.text} /> : p.text,
        )}
        {'\n'}
      </div>
      <textarea
        ref={box}
        aria-readonly="true"
        inputMode="none"
        // What beforeinput cannot refuse is put back by the fixed value.
        onChange={() => undefined}
        spellCheck={false}
        aria-label="Posting text"
        aria-describedby={help}
        value={map.shown}
        onSelect={(e) => {
          const t = e.currentTarget;
          if (t.value !== map.shown) {
            return onSelect(
              null,
              'The text on screen differs from the stored text. Reload the page.',
            );
          }
          const r = { start: map.toStored(t.selectionStart), end: map.toStored(t.selectionEnd) };
          onSelect(trimmed(text, r));
        }}
      />
    </div>
  );
}
