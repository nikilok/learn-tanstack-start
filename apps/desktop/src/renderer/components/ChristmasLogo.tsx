import { useChristmas } from '../hooks/useChristmas';
import { Logo } from './Logo';
import SantaHat from './SantaHat';

/** `Logo`'s viewBox; the hat's overlay shares it to land on the lens. */
export const WORDMARK_VIEW_BOX = '0 0 735 150';

/** Where `Logo` places its lens mark inside that viewBox. */
export const MARK_OFFSET = { x: 30, y: 10 };

/**
 * The wordmark with a Santa hat on its lens from 1 December to 5 January by the local clock, as on
 * the web. `Logo` itself is untouched: the hat is a second SVG over the same box, and the wrapper
 * stays in either season so the layout never changes with it.
 */
export function ChristmasLogo({ className }: { className?: string }) {
  const christmas = useChristmas();
  return (
    <span className="relative block">
      <Logo className={className} />
      {christmas && (
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          viewBox={WORDMARK_VIEW_BOX}
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <g transform={`translate(${MARK_OFFSET.x} ${MARK_OFFSET.y})`}>
            <SantaHat />
          </g>
        </svg>
      )}
    </span>
  );
}
