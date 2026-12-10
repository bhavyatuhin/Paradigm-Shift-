#!/usr/bin/env node
"use strict";

/*
 * Live integration check for the exact parser used by the browser application.
 * The parser body is extracted from index.html so this does not maintain a
 * second implementation of NASA POWER monthly parsing.
 */
const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const html = fs.readFileSync("index.html", "utf8");
const start = html.indexOf("function parsePowerMonthly(j) {");
const end = html.indexOf("\n  function parseOM(j)", start);
assert.notEqual(start, -1, "production parsePowerMonthly function exists");
assert.notEqual(end, -1, "production parsePowerMonthly function has a clear boundary");
const parserSource = html.slice(start, end).trim();

const runtime = `
  const YEARS = [2015, 2024];
  const isNum = (x) => typeof x === "number" && Number.isFinite(x);
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const sd = (a) => a.length > 1
    ? Math.sqrt(a.reduce((s, x) => s + (x - mean(a)) ** 2, 0) / (a.length - 1))
    : null;
  const dim = (y, m) => new Date(y, m, 0).getDate();
  ${parserSource}
  parsePowerMonthly;
`;
const parsePowerMonthly = vm.runInNewContext(runtime, { Date, Math, Object, Array, Number, String });

async function main() {
  const url = new URL("https://power.larc.nasa.gov/api/temporal/monthly/point");
  url.search = new URLSearchParams({
    parameters: "T2M,PRECTOTCORR",
    community: "SB",
    longitude: "0",
    latitude: "0",
    start: "2015",
    end: "2024",
    format: "JSON",
  }).toString();

  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 1200);
    throw new Error(`NASA POWER returned HTTP ${response.status}: ${body}`);
  }
  const payload = await response.json();
  const parsed = parsePowerMonthly(payload);

  assert.equal(parsed.years, 10, "all ten requested years must be complete");
  assert.equal(parsed.coverage, 1, "coverage must be complete");
  assert.equal(parsed.unitsStated, true, "the response must state both expected units");
  assert.ok(Number.isFinite(parsed.tC), "mean air temperature must be finite");
  assert.ok(Number.isFinite(parsed.pYr) && parsed.pYr >= 0, "annual precipitation must be finite and non-negative");
  assert.ok(Number.isFinite(parsed.tRange), "annual temperature range must be finite");

  const summary = {
    status: "PASS",
    endpoint: url.toString(),
    httpStatus: response.status,
    dataset: "NASA POWER monthly meteorology (MERRA-2)",
    requestedPeriod: "2015-2024",
    responseUnits: {
      temperature: payload.parameters?.T2M?.units ?? null,
      precipitation: payload.parameters?.PRECTOTCORR?.units ?? null,
    },
    parsed: {
      years: parsed.years,
      coverage: parsed.coverage,
      meanTemperatureC: parsed.tC,
      meanAnnualPrecipitationMm: parsed.pYr,
      seasonalTemperatureRangeC: parsed.tRange,
      modelElevationM: parsed.elev,
    },
    parserSource: "index.html:function parsePowerMonthly",
    interpretation: "Live reanalysis response accepted by the same parser used in the browser app; not a station observation.",
  };
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
