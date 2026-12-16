/** The `<html>` attribute this script stamps; `ChristmasLogo.module.css` gates the hat on it. */
export const SEASON_ATTR = 'data-season';

/** `SEASON_ATTR`'s value for the Christmas season. */
export const CHRISTMAS = 'christmas';

/** First day of the season as month × 100 + day: 1 December. */
export const CHRISTMAS_FROM = 1201;

/** Last day of the season, inclusive: 5 January, Twelfth Night. */
export const CHRISTMAS_TO = 105;

/**
 * Blocking pre-hydration inline script that stamps `data-season="christmas"` on `<html>` from
 * 1 December to 5 January by the visitor's own calendar. Deciding here rather than in React
 * keeps the hat from popping in after hydration, keeps the server and client markup identical,
 * and stays right on edge-cached documents rendered on another day. The window crosses the
 * year's end.
 */
export const SEASON_INIT_SCRIPT = `(() => {
  try {
    var now = new Date();
    var md = (now.getMonth() + 1) * 100 + now.getDate();
    if (md >= ${CHRISTMAS_FROM} || md <= ${CHRISTMAS_TO}) {
      document.documentElement.setAttribute('${SEASON_ATTR}', '${CHRISTMAS}');
    }
  } catch (_e) {}
})();`;
