// Whether a view of a company page is read: counted against what its session
// may view in a window, and refused once that is used up. Pure: the handlers
// supply what each step reads (lib/page-limit/admit.server).

import { statementFailure } from '../ask/allowance.server';
import type { DocumentMode } from '../session/decide';
import type { HeldSession } from '../session/held';
import type { Allowances, Counted } from './allowance.server';
import type { ViewLimited } from './limit';
import {
  deviceSubject,
  networkSubject,
  sessionSubject,
  type ViewKind,
} from './subjects.server';

/** What the steps read, swapped out in tests. */
export type AdmissionDeps = {
  /** The switch company pages are served by (`DOCUMENT_MODE`, lib/session/decide); null when off. */
  mode: () => DocumentMode | null;
  /** The views a session, a device and a network may each make in a window; null where none is set (lib/page-limit/allowance.server). */
  allowances: () => Allowances;
  /** Whether the request comes from the owner's browser (lib/session/owner). */
  owner: () => Promise<boolean>;
  /** The session the request holds; null when it holds none (lib/session/held). */
  session: () => Promise<HeldSession | null>;
  /** The code an address scope's network is counted under; null when none can be made (lib/page-limit/subjects.server). */
  network: (scope: string) => string | null;
  /** Counts one view against a subject's allowance, or says when the subject may view again. */
  count: (subject: string, allowance: number) => Promise<Counted>;
  /** When a subject waiting out a cooldown may view again; null when it is not waiting. */
  cooling: (subject: string) => Promise<number | null>;
};

/** What a view is answered with before anything is read: admitted, or told when more can be viewed. */
export type ViewAdmission = { status: 'admitted' } | ViewLimited;

const ADMITTED: ViewAdmission = { status: 'admitted' };

/** One count a view is set against: whose it is, the subject of its row, and the views it may reach in a window. */
type Total = {
  of: 'session' | 'device' | 'network';
  subject: string;
  allowance: number;
};

/**
 * The counts a session's view is set against, narrowest first, as they are
 * counted: the session's own (its network and the device it names), that
 * device's on any network, that network's for any device. Each only where its
 * allowance is set and its subject can be named.
 */
function countedFor(
  kind: ViewKind,
  session: HeldSession,
  allowances: Allowances,
  network: string | null,
): Total[] {
  const totals: Total[] = [];
  if (allowances.session !== null && network !== null)
    totals.push({
      of: 'session',
      subject: sessionSubject(kind, network, session.device),
      allowance: allowances.session,
    });
  if (allowances.device !== null && session.device !== null)
    totals.push({
      of: 'device',
      subject: deviceSubject(kind, session.device),
      allowance: allowances.device,
    });
  if (allowances.network !== null && network !== null)
    totals.push({
      of: 'network',
      subject: networkSubject(kind, network),
      allowance: allowances.network,
    });
  return totals;
}

/** When a total waiting out a cooldown opens again; null when it is not waiting, or the wait cannot be read, which is said. */
async function waitOf(
  total: Total,
  deps: AdmissionDeps,
): Promise<number | null> {
  try {
    return await deps.cooling(total.subject);
  } catch (error) {
    console.error('[views] usage could not be read:', statementFailure(error));
    return null;
  }
}

/**
 * Whether a view of `kind` is read. Nothing is counted while company pages
 * are served in full (`mode` off) or no allowance is set, for the owner, or
 * for a request holding no session: at the edge, only a session, the owner
 * or a crawler address passes.
 *
 * A session's view is counted against each of its totals in turn, narrowest
 * first. One found waiting out a cooldown ends it there, so a view refused
 * on a narrower total never counts against a wider one. Under `enforce` the
 * view is then `limited`, told the latest wait among that total, the wider
 * ones, and any narrower one this view brought to its allowance; under
 * `observe` it is only logged. A count that cannot be written is said and the
 * view let through. Never throws.
 */
export async function admitView(
  kind: ViewKind,
  deps: AdmissionDeps,
): Promise<ViewAdmission> {
  const mode = deps.mode();
  if (!mode) return ADMITTED;
  const allowances = deps.allowances();
  if (
    allowances.session === null &&
    allowances.device === null &&
    allowances.network === null
  )
    return ADMITTED;
  if (await deps.owner()) return ADMITTED;
  const session = await deps.session();
  if (session === null) return ADMITTED;
  const totals = countedFor(
    kind,
    session,
    allowances,
    deps.network(session.scope),
  );
  // The narrower totals this view has brought to their allowance: each waits from now.
  const reached: Total[] = [];
  for (const [index, total] of totals.entries()) {
    let counted: Counted;
    try {
      counted = await deps.count(total.subject, total.allowance);
    } catch (error) {
      console.error(
        '[views] usage could not be counted:',
        statementFailure(error),
      );
      continue;
    }
    if (counted.admitted) {
      if (counted.reached) {
        reached.push(total);
        console.info(`[views] ${kind}: allowance reached (${total.of})`);
      }
      continue;
    }
    const refuse = mode === 'enforce';
    console.info(
      `[views] ${kind}: limited (${total.of})${refuse ? '' : ' (not enforced)'}`,
    );
    if (!refuse) return ADMITTED;
    const others = await Promise.all(
      [...reached, ...totals.slice(index + 1)].map((other) =>
        waitOf(other, deps),
      ),
    );
    return {
      status: 'limited',
      until: Math.max(counted.until, ...others.map((until) => until ?? 0)),
    };
  }
  return ADMITTED;
}
