import { getRequest } from '@tanstack/react-start/server';
import { waitUntil } from '@vercel/functions';

import { db } from '../../db.server';
import type { Run } from '../ask/allowance.server';
import { documentMode } from '../session/decide';
import { heldSession } from '../session/held';
import { ownerRequest } from '../session/owner';
import { admitView, type ViewAdmission } from './admission.server';
import {
  coolingUntil,
  countView,
  pruneViews,
  viewAllowances,
} from './allowance.server';
import { networkCode, type ViewKind } from './subjects.server';

/** Runs one statement of the views' count. */
const run: Run = (statement) => db.execute(statement);

/** Clears the spent rows behind a count, past the response. Never throws: a count's answer never turns on it. */
function tidy(): void {
  try {
    waitUntil(pruneViews(run));
  } catch {
    // Nothing waits on the prune.
  }
}

/**
 * Whether the current request's view of `kind` is read (lib/page-limit/admission.server), counted
 * in `page_usage`. Never throws.
 */
export function admitRequestView(kind: ViewKind): Promise<ViewAdmission> {
  const { headers } = getRequest();
  return admitView(kind, {
    mode: () => documentMode(),
    allowances: () => viewAllowances(),
    owner: () => ownerRequest(headers),
    session: () => heldSession(headers),
    network: (scope) => networkCode(scope),
    count: async (subject, allowance) => {
      const counted = await countView(subject, allowance, run);
      tidy();
      return counted;
    },
    cooling: (subject) => coolingUntil(subject, run),
  });
}
