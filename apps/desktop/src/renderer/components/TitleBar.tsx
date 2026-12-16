import { useLayoutEffect, useRef, useState } from 'react';

import { useTitleBar } from '../hooks/useTitleBar';
import { tooltipHover, tooltipLeave } from '../tooltip';
import { ChristmasLogo } from './ChristmasLogo';
import { Controls } from './Controls';
import { NavControls } from './NavControls';
import { TitlePill } from './TitlePill';
import { WindowControls } from './WindowControls';

/** The desktop title bar. macOS uses native traffic lights (left); Windows/Linux draw their own window buttons (right). */
export function TitleBar() {
  const {
    canGoBack,
    canGoForward,
    title,
    themeMode,
    cursorOn,
    filterCount,
    copied,
    platform,
    maximized,
    back,
    forward,
    command,
    windowControl,
  } = useTitleBar();
  const isMac = platform === 'darwin';

  // Center the title in the gap between the clusters (not the window): measure their inner
  // edges so it uses all the free space and only truncates when it genuinely can't fit.
  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const [titleInset, setTitleInset] = useState<{
    left: number;
    right: number;
  } | null>(null);
  useLayoutEffect(() => {
    const l = leftRef.current;
    const r = rightRef.current;
    if (!l || !r) return;
    const GAP = 16; // breathing room between the title and each cluster
    const measure = (): void => {
      const left = Math.round(l.getBoundingClientRect().right + GAP);
      const right = Math.round(
        window.innerWidth - r.getBoundingClientRect().left + GAP,
      );
      // Keep the same object when unchanged so React bails on the extra re-render.
      setTitleInset((prev) =>
        prev && prev.left === left && prev.right === right
          ? prev
          : { left, right },
      );
    };
    measure();
    const ro = new ResizeObserver(measure); // clusters are fixed-width, but stay robust
    ro.observe(l);
    ro.observe(r);
    return () => ro.disconnect();
  }, []);

  const controls = (
    <Controls
      themeMode={themeMode}
      cursorOn={cursorOn}
      filterCount={filterCount}
      copied={copied}
      onCommand={command}
    />
  );

  return (
    <>
      {/* Left cluster: logo Home button + nav arrows. macOS traffic-light gutter is padding on the cluster (a drag region), not the no-drag button — else clicks beside the lights navigate home and lose window-drag. */}
      <div
        ref={leftRef}
        className={`absolute top-1/2 left-2 flex -translate-y-1/2 items-center gap-2 ${
          isMac ? 'pl-[102px]' : ''
        }`}
      >
        <button
          type="button"
          aria-label="Go to home page"
          onClick={() => command('home')}
          onMouseEnter={tooltipHover('home')}
          onMouseDown={tooltipLeave}
          onMouseLeave={tooltipLeave}
          className={`no-drag flex h-8 cursor-pointer items-center transition-opacity hover:opacity-80 ${
            isMac ? 'pr-3.5' : 'px-3.5'
          }`}
        >
          <ChristmasLogo className="h-7 w-auto" />
        </button>
        <NavControls
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onBack={back}
          onForward={forward}
        />
      </div>

      <TitlePill title={title} inset={titleInset} />

      {/* Right: utility controls. On Windows/Linux the custom window buttons sit at the corner. */}
      {isMac ? (
        <div
          ref={rightRef}
          className="absolute top-1/2 right-(--tb-controls-right) -translate-y-1/2"
        >
          {controls}
        </div>
      ) : (
        <div ref={rightRef} className="absolute top-0 right-0 flex h-full">
          <div className="flex items-center px-2">{controls}</div>
          <WindowControls maximized={maximized} onAction={windowControl} />
        </div>
      )}
    </>
  );
}
