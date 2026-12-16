import Logo from './Logo';
import SantaHat from './SantaHat';

import styles from './ChristmasLogo.module.css';

/** `Logo`'s viewBox; the hat's overlay must share it to land on the lens. */
export const WORDMARK_VIEW_BOX = '0 0 735 150';

/** Where `Logo` places its lens mark inside that viewBox. */
export const MARK_OFFSET = { x: 30, y: 10 };

/**
 * The header's Christmas logo: the original `Logo`, untouched, with a Santa hat laid over its
 * lens. The hat shows only while `season-init` has stamped the season on `<html>`, so out of
 * season this is exactly the original logo.
 */
export default function ChristmasLogo({ className }: { className?: string }) {
  return (
    <span className={styles.wrap}>
      <Logo className={className} />
      <svg
        className={styles.hat}
        viewBox={WORDMARK_VIEW_BOX}
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <g transform={`translate(${MARK_OFFSET.x} ${MARK_OFFSET.y})`}>
          <SantaHat />
        </g>
      </svg>
    </span>
  );
}
