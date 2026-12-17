/** First day of the Christmas season as month × 100 + day: 1 December, as the web's season-init. */
export const CHRISTMAS_FROM = 1201;

/** Last day of the season, inclusive: 5 January, Twelfth Night. */
export const CHRISTMAS_TO = 105;

/** True from 1 December to 5 January by the local calendar: the web's rule, so both switch on the same day. */
export function isChristmas(now: Date): boolean {
  const md = (now.getMonth() + 1) * 100 + now.getDate();
  return md >= CHRISTMAS_FROM || md <= CHRISTMAS_TO;
}
