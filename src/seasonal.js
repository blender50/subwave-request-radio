// Christmas music: what counts as a Christmas track, and whether it's the season for one.
// WWARDJD: a real DJ doesn't drop "Silent Night" into a Johnny Cash set in July, unless asked.

const XMAS_TAG = /christmas|xmas|holiday|\bnoel\b|yule/i;
// Album titles: not "holiday" ("Holiday" is a Madonna and a Green Day title, not a Christmas album).
const XMAS_ALBUM = /christmas|xmas|\bnoel\b|yule/i;
const XMAS_TITLE =
  /\b(christmas|xmas|santa( claus)?(?! (fe|monica|cruz|barbara|ana|rosa|maria|clara|catalina|teresa|lucia|marta|anna)\b)|jingle|sleigh( ride)?|mistletoe|rudolph|reindeer|noel|nowell|yule(tide)?|silent night|o holy night|deck the halls?|feliz navidad|little drummer boy|frosty the snowman|winter wonderland|let it snow|joy to the world|hark the herald|away in a manger|o come,? all ye faithful|we three kings|god rest ye|carol of the bells|o little town of bethlehem|it came upon the midnight clear)\b/i;

// A track is a Christmas track if it's tagged as one, sits on a Christmas album, or has a clearly
// Christmas title. Album titles use the tag words only ("Christmas Island", "The Christmas Spirit").
export function isChristmas(t) {
  if (!t) return false;
  const genres = t.genres?.length ? t.genres : t.genre ? String(t.genre).split(/[,;/]/) : [];
  if (genres.some((g) => XMAS_TAG.test(g))) return true;
  if (t.album && XMAS_ALBUM.test(t.album)) return true;
  return XMAS_TITLE.test(t.title || '');
}

// "11-15..12-31" (month-day to month-day, inclusive; may wrap the new year: "12-01..01-06").
export const SEASON_PATTERN = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\.\.(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function inSeason(season, date = new Date()) {
  const m = SEASON_PATTERN.exec(String(season || '').trim());
  if (!m) return true; // unreadable season: don't hide anything
  const md = (mo, d) => Number(mo) * 100 + Number(d);
  const from = md(m[1], m[2]);
  const to = md(m[3], m[4]);
  const today = md(date.getMonth() + 1, date.getDate());
  return from <= to ? today >= from && today <= to : today >= from || today <= to;
}

// Words a listener uses for Christmas music.
export const CHRISTMAS_WORDS = /^(christmas|xmas|holiday|holidays|festive|yuletide|carols|christmas carols|seasonal)$/;
