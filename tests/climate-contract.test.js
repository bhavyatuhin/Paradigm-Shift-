'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('Open-Meteo historical requests pin the ERA5 model', () => {
  assert.match(html, /models=era5/);
});

test('NASA POWER parsers require explicit documented units', () => {
  assert.equal((html.match(/if \(tU !== "C"\)/g) || []).length, 2);
  assert.equal((html.match(/if \(pU !== "mm\/day"\)/g) || []).length, 2);
});

test('Open-Meteo parser requires explicit documented units', () => {
  assert.match(html, /if \(u\.temperature_2m_mean !== "°C"\)/);
  assert.match(html, /if \(u\.precipitation_sum !== "mm"\)/);
});

test('monthly climate candidates require the same complete requested years', () => {
  assert.match(html, /every candidate must cover the same complete/);
  assert.match(html, /full\.length !== want/);
});

test('daily climate parser validates ISO date strings with a digit pattern', () => {
  assert.ok(html.includes('if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(t))'));
});

test('daily climate candidates require every daily value and never prorate precipitation', () => {
  assert.match(html, /a\.t\.length === days && a\.pn === days/);
  assert.match(html, /missing daily values are not prorated/);
  assert.doesNotMatch(html, /a\.p \* \(a\.n \/ a\.pn\)/);
});

test('climate cache version is bumped after changing parser acceptance rules', () => {
  assert.match(html, /eae-live-v2:/);
  assert.doesNotMatch(html, /eae-live-v1:/);
});

test('NASA POWER monthly probe uses the POWER monthly parser, not Open-Meteo', () => {
  const probeStart = html.indexOf('async function probe()');
  const probeEnd = html.indexOf('\n  function tab()', probeStart);
  assert.notEqual(probeStart, -1, 'live climate probe function exists');
  assert.notEqual(probeEnd, -1, 'live climate probe function has a clear boundary');
  const probe = html.slice(probeStart, probeEnd);
  assert.match(probe, /powerm:\s*parsePowerMonthly/);
  assert.match(probe, /om:\s*parseOM/);
  assert.doesNotMatch(probe, /powerm:\s*parseOM/);
});

test('NASA POWER monthly candidate retrieval uses the same POWER monthly parser', () => {
  const fetchStart = html.indexOf('async function fetchPoints(');
  const fetchEnd = html.indexOf('\n  /* ---------------- records -> data-core observations', fetchStart);
  assert.notEqual(fetchStart, -1, 'live candidate fetch function exists');
  assert.notEqual(fetchEnd, -1, 'live candidate fetch function has a clear boundary');
  const fetch = html.slice(fetchStart, fetchEnd);
  assert.match(fetch, /powerm:\s*parsePowerMonthly/);
  assert.doesNotMatch(fetch, /powerm:\s*parseOM/);
});
