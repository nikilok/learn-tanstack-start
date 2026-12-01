import { Link } from '@tanstack/react-router';
import type { CSSProperties } from 'react';

import { keepEnter } from '../lib/ask/enter';
import { type AskTrade, tradeCopy } from '../lib/ask/trade';

/** What the register says of a question's trade, with the link to its listing (lib/ask/trade). Following it is a plain filter navigation, which ends the question as any other does. */
export default function TradeLine({
  trade,
  className,
  style,
}: {
  trade: AskTrade;
  className?: string;
  style?: CSSProperties;
}) {
  const { text, action } = tradeCopy(trade);
  return (
    <p className={className} style={style}>
      {text}{' '}
      <Link
        to="/"
        search={{ search: '', ...trade.params }}
        // Leaves the box, which re-syncs its text only while unfocused (SearchInput).
        onClick={() => {
          const active = document.activeElement;
          if (active instanceof HTMLElement) active.blur();
        }}
        onKeyDown={keepEnter}
        className="font-medium whitespace-nowrap text-(--sea-ink) underline underline-offset-2"
      >
        {action}
      </Link>
    </p>
  );
}
