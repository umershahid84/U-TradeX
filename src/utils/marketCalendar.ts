// New York Stock Exchange calendar, worked out by rule: full holidays, 1 pm early closes and the time of the closing
// bell (which moves in UTC with daylight saving). One-off closures (a day of mourning, a storm) are not known in advance.

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const dow = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The nth weekday of a month (n = -1 for the last one); weekday 0 is Sunday */
const nth = (y: number, m: number, weekday: number, n: number): string => {
  if (n > 0) return iso(y, m, 1 + ((weekday - dow(y, m, 1) + 7) % 7) + (n - 1) * 7);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return iso(y, m, last - ((dow(y, m, last) - weekday + 7) % 7));
};

/** Good Friday: two days before Easter Sunday (Gregorian computus) */
const goodFriday = (y: number): string => {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return addDays(iso(y, month, day), -2);
};

const cache = new Map<number, { closed: Map<string, string>; early: Set<string> }>();

const yearOf = (y: number) => {
  const hit = cache.get(y);
  if (hit) return hit;
  const closed = new Map<string, string>();
  // a holiday on Sunday is kept on Monday, one on Saturday on the Friday before (except New Year's Day, which is then skipped)
  const fixed = (m: number, d: number, name: string, satToFri = true) => {
    const w = dow(y, m, d);
    const date = iso(y, m, d);
    if (w === 0) closed.set(addDays(date, 1), name);
    else if (w === 6) { if (satToFri) closed.set(addDays(date, -1), name); }
    else closed.set(date, name);
  };
  fixed(1, 1, "New Year's Day", false);
  closed.set(nth(y, 1, 1, 3), 'Martin Luther King Jr. Day');
  closed.set(nth(y, 2, 1, 3), "Presidents' Day");
  closed.set(goodFriday(y), 'Good Friday');
  closed.set(nth(y, 5, 1, -1), 'Memorial Day');
  if (y >= 2022) fixed(6, 19, 'Juneteenth');
  fixed(7, 4, 'Independence Day');
  closed.set(nth(y, 9, 1, 1), 'Labor Day');
  const thanksgiving = nth(y, 11, 4, 4);
  closed.set(thanksgiving, 'Thanksgiving');
  fixed(12, 25, 'Christmas');
  const early = new Set<string>();
  for (const d of [iso(y, 7, 3), addDays(thanksgiving, 1), iso(y, 12, 24)]) {
    const w = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (w !== 0 && w !== 6 && !closed.has(d)) early.add(d);
  }
  const out = { closed, early };
  cache.set(y, out);
  return out;
};

/** Name of the full-day market holiday on a New York date (YYYY-MM-DD), or null */
export const holidayName = (date: string): string | null => yearOf(+date.slice(0, 4)).closed.get(date) ?? null;

/** The market has a regular session on this New York date */
export const isTradingDay = (date: string): boolean => {
  const w = new Date(`${date}T12:00:00Z`).getUTCDay();
  return w !== 0 && w !== 6 && !holidayName(date);
};

export const nextDate = (date: string): string => addDays(date, 1);

/** Closing bell in minutes after midnight New York time: 4 pm, or 1 pm on early-close days */
export const closeMinutes = (date: string): number => (yearOf(+date.slice(0, 4)).early.has(date) ? 13 * 60 : 16 * 60);

const offsetFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', hour: '2-digit' });
/** Milliseconds of a New York wall-clock time (minutes after midnight) on a date. The clocks change at 2 am on Sundays, so noon's offset holds all session. */
export const nyTime = (date: string, minutes: number): number => {
  const noonUtc = Date.parse(`${date}T12:00:00Z`);
  const offsetH = 12 - Number(offsetFmt.format(new Date(noonUtc)));
  return Date.parse(`${date}T00:00:00Z`) + (offsetH * 60 + minutes) * 60_000;
};

const closeCache = new Map<string, number>();
/** When the regular session of a New York date ends (also when that day's options stop trading) */
export const closeTime = (date: string): number => {
  let t = closeCache.get(date);
  if (t === undefined) closeCache.set(date, (t = nyTime(date, closeMinutes(date))));
  return t;
};
