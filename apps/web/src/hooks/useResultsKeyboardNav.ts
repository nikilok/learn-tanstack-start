import type { Virtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { enterOpensRow } from '../lib/ask/enter';

/**
 * Scroll the page up so the highlighted row sits below the sticky search
 * pill. The virtualizer's scrollToIndex puts the row at viewport top, but the
 * pill overlays the top region — without this nudge the row hides behind it.
 */
function nudgeBelowStickyHeader(index: number) {
  const card = document.querySelector(`[data-index="${index}"]`);
  const pill = document.querySelector('[data-sticky-search]');
  if (!card || !pill) return;
  const cardTop = card.getBoundingClientRect().top;
  const pillBottom = pill.getBoundingClientRect().bottom;
  if (cardTop < pillBottom) {
    window.scrollBy({ top: cardTop - pillBottom });
  }
}

/** A list whose rows Enter may always open. */
const always = () => true;

/**
 * Keyboard navigation for the search results list. ArrowDown/ArrowUp move a
 * highlight through the rows (clamped at the ends), Enter activates the
 * highlighted row so TanStack Router's viewTransition click handler runs
 * unchanged, unless `enterOpens`, asked at the press, says no: a touch
 * keyboard's Enter is left to the search box, and so is Enter pressed while
 * the rows are not for the text the box shows. Works whether or not the search input is focused — arrows are
 * consumed globally as long as there are results. Real pointer movement also
 * sets the highlight to whichever row the cursor is over, so keyboard and
 * mouse can interleave: highlight follows the input device. Highlight resets
 * when the search query changes so a stale index doesn't carry over.
 */
export function useResultsKeyboardNav({
  count,
  virtualizer,
  onActivate,
  enterOpens = always,
}: {
  count: number;
  virtualizer: Virtualizer<Window, Element>;
  onActivate: (index: number) => void;
  enterOpens?: () => boolean;
}) {
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  // Accumulated lens rotation: each step adds (or subtracts) the per-step
  // delta so the lens picks up where it left off, instead of snapping to 0
  // before each animation. `from` is the angle the new card's lens should
  // start at; `to` is where it should land.
  const [rotation, setRotation] = useState({ from: 0, to: 0 });

  const stateRef = useRef({
    count,
    highlightedIndex,
    virtualizer,
    onActivate,
    enterOpens,
  });
  stateRef.current = {
    count,
    highlightedIndex,
    virtualizer,
    onActivate,
    enterOpens,
  };

  const moveHighlight = useCallback((next: number) => {
    const prev = stateRef.current.highlightedIndex;
    if (next === prev) return;
    const delta = next > prev ? 120 : -120;
    setRotation(({ to }) => ({ from: to, to: to + delta }));
    setHighlightedIndex(next);
  }, []);

  useEffect(() => {
    if (count === 0) return;
    const handler = (e: KeyboardEvent) => {
      const s = stateRef.current;
      if (s.count === 0) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Don't steal arrow/enter from the IME candidate popup during composition.
      if (e.isComposing) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next =
          s.highlightedIndex < 0
            ? 0
            : Math.min(s.highlightedIndex + 1, s.count - 1);
        // flushSync commits the highlight DOM update before the synchronous
        // scroll, otherwise the browser paints one frame with the new scroll
        // position but the old highlight class.
        flushSync(() => moveHighlight(next));
        s.virtualizer.scrollToIndex(next);
        nudgeBelowStickyHeader(next);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const next = s.highlightedIndex <= 0 ? 0 : s.highlightedIndex - 1;
        flushSync(() => moveHighlight(next));
        // At the top, scroll past the list to reveal the search input above it.
        if (next === 0) {
          window.scrollTo({ top: 0 });
        } else {
          s.virtualizer.scrollToIndex(next);
          nudgeBelowStickyHeader(next);
        }
      } else if (
        e.key === 'Enter' &&
        enterOpensRow(s.highlightedIndex, s.enterOpens())
      ) {
        e.preventDefault();
        s.onActivate(s.highlightedIndex);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [count, moveHighlight]);

  // Real pointer movement sets the highlight to whatever card sits under the
  // cursor. Coord-delta filter ignores Safari's synthetic mousemove during
  // programmatic scroll (same clientX/Y), so keyboard-driven scrolls don't
  // jump the highlight to whatever's under the stationary cursor. Throttled
  // to one elementFromPoint lookup per frame.
  useEffect(() => {
    let lastX: number | null = null;
    let lastY: number | null = null;
    let pendingX = 0;
    let pendingY = 0;
    let rafId: number | null = null;

    const updateFromHover = () => {
      rafId = null;
      const el = document.elementFromPoint(pendingX, pendingY);
      const wrapper = el?.closest<HTMLElement>('[data-index]');
      if (!wrapper) return;
      const index = Number(wrapper.dataset.index);
      if (Number.isNaN(index)) return;
      moveHighlight(index);
    };

    const handler = (e: MouseEvent) => {
      if (e.clientX === lastX && e.clientY === lastY) return;
      const initialized = lastX !== null;
      lastX = e.clientX;
      lastY = e.clientY;
      if (!initialized) return;
      pendingX = e.clientX;
      pendingY = e.clientY;
      if (rafId === null) rafId = requestAnimationFrame(updateFromHover);
    };

    window.addEventListener('mousemove', handler);
    return () => {
      window.removeEventListener('mousemove', handler);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [moveHighlight]);

  return { highlightedIndex, rotation, moveHighlight };
}
