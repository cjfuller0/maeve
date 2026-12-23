const test = require("node:test");
const assert = require("node:assert/strict");
const { holidayOn, holidayFor } = require("../src/shared/holidays");

test("holidays by date", () => {
  const cases = {
    "2026-10-16": null, "2026-10-17": "halloween", "2026-10-31": "halloween", "2026-11-01": null,
    "2026-11-22": null, "2026-11-23": "thanksgiving", "2026-11-26": "thanksgiving", "2026-11-29": "thanksgiving", "2026-11-30": null,
    "2027-11-25": "thanksgiving", "2029-11-22": "thanksgiving", "2028-11-23": "thanksgiving", "2029-11-29": null,
    "2026-12-01": "christmas", "2026-12-27": "christmas", "2026-12-28": null, "2026-12-31": "new-year", "2027-01-01": "new-year", "2027-01-02": null,
    "2027-02-14": "valentines", "2027-02-15": null,
    "2026-04-05": "easter", "2027-03-28": "easter", "2024-03-31": "easter", "2038-04-25": "easter", "2027-03-25": null, "2027-03-30": null,
  };
  for (const [d, want] of Object.entries(cases)) assert.equal(holidayOn(new Date(`${d}T12:00:00`)), want, d);
  const summer = new Date("2026-07-01T12:00:00");
  assert.deepEqual(["auto", "off", "easter"].map((s) => holidayFor(s, summer)), [null, null, "easter"]);
});
