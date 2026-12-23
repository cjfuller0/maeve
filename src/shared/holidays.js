// Which holiday it is, for the decorations.
"use strict";

const HOLIDAYS = ["halloween", "thanksgiving", "christmas", "new-year", "valentines", "easter"];

/** Easter Sunday of a year (the Gregorian computus): [month, day]. */
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return [Math.floor(n / 31), (n % 31) + 1];
}

/** The holiday on a local date, or null. */
function holidayOn(date) {
  const y = date.getFullYear();
  const day = (m, d) => Date.UTC(y, m - 1, d) / 864e5;
  const today = day(date.getMonth() + 1, date.getDate());
  const within = (from, to) => today >= from && today <= to;
  if (within(day(10, 17), day(10, 31))) return "halloween";
  // the fourth Thursday of November, from its Monday to its Sunday
  const thursday = day(11, 22 + ((4 - new Date(Date.UTC(y, 10, 22)).getUTCDay() + 7) % 7));
  if (within(thursday - 3, thursday + 3)) return "thanksgiving";
  if (within(day(12, 1), day(12, 27))) return "christmas";
  if (today === day(12, 31) || today === day(1, 1)) return "new-year";
  if (within(day(2, 12), day(2, 14))) return "valentines";
  const sunday = day(...easter(y));
  if (within(sunday - 2, sunday + 1)) return "easter"; // Good Friday to Monday
  return null;
}

/** What the setting calls for: a holiday's name, or null. */
const holidayFor = (setting, date = new Date()) => (setting === "auto" ? holidayOn(date) : HOLIDAYS.includes(setting) ? setting : null);

module.exports = { HOLIDAYS, holidayOn, holidayFor };
