import { useEffect, useState } from 'react';

import { noteCompanyView } from '../lib/device/beacons';
import { createViewNoter } from '../lib/device/views';

/**
 * Notes one view for each company a mounted company page shows, SPA navigations included, whether
 * the page's data was read or refused (lib/page-limit). The noter lasts the mount, so a
 * double-invoked effect notes once.
 */
export function useCompanyView(slug: string): void {
  const [note] = useState(() => createViewNoter(noteCompanyView));
  useEffect(() => {
    note(slug);
  }, [note, slug]);
}
