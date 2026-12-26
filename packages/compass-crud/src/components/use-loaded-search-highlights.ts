import { useLayoutEffect, type RefObject } from 'react';
import type { Hit } from '../utils/search-documents';

// The field gets a frame when its text cannot be marked, see DocumentList.
export const MARKED_ATTRIBUTE = 'data-loaded-search-marked';

function rangesFor(element: Element, query: RegExp) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const ranges: { range: Range; offset: number }[] = [];
  let offset = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = node.nodeValue ?? '';
    const start = offset;
    offset += text.length;
    if (text.length > 16 * 1024) continue;
    for (const match of text.matchAll(query)) {
      if (ranges.length >= 256) return ranges;
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      ranges.push({ range, offset: start + match.index });
    }
  }
  return ranges;
}

function jsonFieldRange(text: string, path: Hit['path']) {
  const containers: { path: Hit['path']; arrayIndex?: number }[] = [];
  const keyPattern = /^("(?:[^"\\]|\\.)*"):\s*/;
  let offset = 0;
  let from: number | undefined;
  for (const line of text.split('\n')) {
    const start = offset;
    offset += line.length + 1;
    const trimmed = line.trimStart();
    if (!trimmed) continue;
    const parent = containers.at(-1);
    if (trimmed.startsWith('}') || trimmed.startsWith(']')) {
      const closed = containers.pop();
      if (from !== undefined && closed?.path.length === path.length) {
        return { from, to: offset };
      }
      continue;
    }
    const key = keyPattern.exec(trimmed);
    const valuePath = parent ? [...parent.path] : [];
    if (key) {
      const property: unknown = JSON.parse(key[1]);
      if (typeof property === 'string') valuePath.push(property);
    } else if (parent?.arrayIndex !== undefined) {
      valuePath.push(parent.arrayIndex++);
    }
    const value = trimmed.slice(key?.[0].length ?? 0);
    const bracket = value === '{' || value === '[';
    if (bracket) {
      containers.push({
        path: valuePath,
        arrayIndex: value === '[' ? 0 : undefined,
      });
    }
    if (
      valuePath.length === path.length &&
      path.every((part, index) => valuePath[index] === part)
    ) {
      if (!bracket) return { from: start, to: offset };
      from = start;
    }
  }
}

function listField(card: Element, hit: Hit) {
  let field = hit.doc.get(String(hit.path[0]));
  // Children of a folded field are not on screen, and reading them here would
  // create them while scrolling.
  for (const key of hit.path.slice(1)) {
    if (!field?.expanded) return;
    field = field.elements?.get(key);
  }
  return (
    field &&
    card.querySelector(
      `[data-document-element][data-id="${
        field.uuid
      }"] [data-testid="hadron-document-element-${
        hit.inName ? 'key' : 'value'
      }"]`
    )
  );
}

function overlaps(range: Range, box: HTMLElement) {
  const hit = range.getBoundingClientRect();
  const over = box.getBoundingClientRect();
  return (
    hit.right > over.left &&
    hit.left < over.right &&
    hit.top < over.bottom &&
    hit.bottom > over.top
  );
}

function highlight(name: string, priority: number) {
  const existing = CSS.highlights.get(name);
  if (existing) return existing;
  const created = new Highlight();
  created.priority = priority;
  CSS.highlights.set(name, created);
  return created;
}

export function useLoadedSearchHighlights(
  contentRef: RefObject<HTMLDivElement> | undefined,
  searchRef: RefObject<HTMLDivElement>,
  view: 'List' | 'Table' | 'JSON',
  hits: readonly Hit[] | undefined,
  current: Hit | undefined,
  text: string,
  navigationSequence: number | undefined
) {
  useLayoutEffect(() => {
    const content = contentRef?.current;
    const box = searchRef.current;
    if (navigationSequence === undefined) box?.style.removeProperty('top');
    if (
      !content ||
      !hits?.length ||
      !text ||
      typeof Highlight === 'undefined' ||
      typeof CSS === 'undefined' ||
      !CSS.highlights
    )
      return;
    const match = highlight('compass-loaded-match', 0);
    const selected = highlight('compass-loaded-current', 1);
    const ranges = new Set<Range>();
    const currentRanges = new Set<Range>();
    const query = new RegExp(
      text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      'giu'
    );
    const byDocument = new Map<string, Hit[]>();
    for (const hit of hits) {
      const added = byDocument.get(hit.doc.uuid);
      if (added) added.push(hit);
      else byDocument.set(hit.doc.uuid, [hit]);
    }
    let frame = 0;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let scrolled = false;
    function clear() {
      for (const range of ranges) match.delete(range);
      for (const range of currentRanges) selected.delete(range);
      ranges.clear();
      currentRanges.clear();
      content?.removeAttribute(MARKED_ATTRIBUTE);
    }
    function add(element: Element, isCurrent: (offset: number) => boolean) {
      for (const { range, offset } of rangesFor(element, query)) {
        const onCurrent = isCurrent(offset);
        if (!onCurrent && ranges.size >= 4000) continue;
        const marks = onCurrent ? selected : match;
        marks.add(range);
        (onCurrent ? currentRanges : ranges).add(range);
      }
    }
    function paint() {
      if (!content) return;
      clear();
      const selector =
        view === 'List'
          ? '[data-testid="hadron-document"]'
          : view === 'JSON'
            ? '[data-loaded-search-json]'
            : '[data-loaded-search-table-row]';
      for (const card of content.querySelectorAll(selector)) {
        if (!card.getClientRects().length) continue;
        const id = card.getAttribute('data-id');
        const documentHits = id ? byDocument.get(id) : undefined;
        if (!documentHits) continue;
        if (view === 'JSON') {
          const currentPath =
            current?.doc.uuid === id ? current?.path : undefined;
          const preview = card.querySelector(
            'pre[data-testid="json-text"], pre[data-testid="json-preview"]'
          );
          if (preview) {
            const active =
              currentPath &&
              jsonFieldRange(preview.textContent ?? '', currentPath);
            add(
              preview,
              (offset) =>
                !!active && offset >= active.from && offset < active.to
            );
          } else {
            const lines = card.querySelectorAll('.cm-line');
            const key = currentPath?.at(-1);
            const keyText =
              typeof key === 'string' ? JSON.stringify(key) + ':' : undefined;
            const selectedLine = keyText
              ? [...lines].find((line) =>
                  line.textContent?.trimStart().startsWith(keyText)
                )
              : undefined;
            for (const line of lines) add(line, () => line === selectedLine);
          }
          continue;
        }
        for (const hit of documentHits) {
          const tableField =
            view === 'Table' ? CSS.escape(String(hit.path[0])) : '';
          const field =
            view === 'List'
              ? listField(card, hit)
              : hit.inName
                ? content.querySelector(
                    `[role="columnheader"][data-field="${tableField}"]`
                  )
                : card.querySelector(`[data-field="${tableField}"]`);
          if (field) add(field, () => hit === current);
        }
      }
      const range = currentRanges.values().next().value;
      content.toggleAttribute(MARKED_ATTRIBUTE, !!range);
      if (navigationSequence === undefined || scrolled || !range || !box)
        return;
      scrolled = true;
      if (view === 'JSON' || overlaps(range, box)) {
        range.startContainer.parentElement?.scrollIntoView?.({
          block: 'center',
          inline: 'nearest',
        });
      }
      settle = setTimeout(keepClear, 100);
    }
    // At the top of the documents there is nothing left to scroll, there the
    // search moves below the match, like in a browser.
    function keepClear() {
      const range = currentRanges.values().next().value;
      const pane = box?.offsetParent;
      if (!range || !box || !pane) return;
      box.style.removeProperty('top');
      if (!overlaps(range, box)) return;
      const bounds = pane.getBoundingClientRect();
      const below = range.getBoundingClientRect().bottom - bounds.top + 8;
      if (below + box.offsetHeight <= bounds.height) {
        box.style.top = `${below}px`;
      }
    }
    const observer = new MutationObserver((changes) => {
      if (changes.every(({ target }) => box?.contains(target))) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    });
    observer.observe(content, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    frame = requestAnimationFrame(paint);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      clear();
    };
  }, [contentRef, searchRef, view, hits, current, text, navigationSequence]);
}
