import { useEffect, useState } from 'react';

import { isChristmas } from '../season';

/** How often an open window re-reads the date: the title bar never reloads, and a Mac may sleep across midnight. */
const RECHECK_MS = 60_000;

/** The local calendar's Christmas season, read at mount, then every minute and whenever the view is shown again. */
export function useChristmas(): boolean {
  const [on, setOn] = useState(() => isChristmas(new Date()));
  useEffect(() => {
    const check = () => setOn(isChristmas(new Date()));
    const id = setInterval(check, RECHECK_MS);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return on;
}
