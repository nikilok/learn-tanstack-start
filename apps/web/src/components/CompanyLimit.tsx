import type { ReactNode } from 'react';

import { limitNotice } from '../lib/page-limit/limit';

import examples from './AskExamples.module.css';
import styles from './CompanyLimit.module.css';

/**
 * A company page that did not open because the limit on company pages holds (lib/page-limit): the
 * company's name, when more can be opened, and `back`, the way back to the search, in the page's
 * own frame. Rendered in the browser only: the time is said in the visitor's own zone.
 */
export function CompanyLimit({
  name,
  until,
  back,
}: {
  name: string;
  until: number;
  back?: ReactNode;
}) {
  const { title, detail } = limitNotice(until);
  return (
    <main className="page-wrap min-h-[50vh] px-4 py-16">
      <section className="mx-auto max-w-2xl">
        <div className="page-flip-details">
          <div className="rounded-lg bg-(--sponsor-card-bg) p-6 shadow-(--shadow-card)">
            <h1 className="text-xl font-semibold text-(--sea-ink)">{name}</h1>
            <div className={`mt-4 ${styles.notice}`} role="status">
              <span
                className={`${examples.mark} ${styles.ring}`}
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-medium text-balance text-(--sea-ink)">
                  {title}
                </p>
                <p className="mt-1 text-sm leading-relaxed text-pretty text-(--sea-ink-soft)">
                  {detail}
                </p>
              </div>
            </div>
          </div>
        </div>
        {back}
      </section>
    </main>
  );
}
