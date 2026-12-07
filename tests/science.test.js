'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Core = require('../science/analog-data-core.js');
const Uncertainty = require('../science/analog-uncertainty.js');
const Temporal = require('../science/analog-temporal.js');
const Provenance = require('../science/analog-provenance.js');
const Matching = require('../science/analog-matching-engine.js');
const Profiles = require('../science/analog-mission-profiles.js');
const Report = require('../science/analog-report.js');
const Terrain = require('../science/terrain-nasadem.js');

// All literal measurements in this file are deterministic synthetic test fixtures.
// They are not observations and must never be exported as scientific project evidence.

function makeObservation(overrides = {}) {
  return {
    id: 'TEST.OBS.001',
    body: 'Earth',
    location: { latitude: 0, longitude: 0, coordinateSystem: 'WGS84 geographic' },
    feature: 'temperature_mean',
    measurement: { value: 0, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' },
    time: { start: '2015-01-01', end: '2024-12-31' },
    spatialResolution: { value: 0.5, unit: 'deg' },
    dataStatus: 'derived',
    processingHistory: [{ step: 'test-fixture', description: 'Synthetic value created only to test the engine contract.' }],
    provenance: { sourceName: 'Synthetic unit-test fixture', datasetId: 'TEST-FIXTURE-v1', sourceUrl: 'https://example.org/test-fixture' },
    ...overrides
  };
}

function makeProfile() {
  return {
    profileId: 'unit-test-temperature-profile',
    version: '1.0.0',
    status: 'researcher_supplied',
    body: 'Earth',
    title: 'Synthetic unit-test temperature profile',
    researchQuestion: 'Does the deterministic matching engine compare a valid observation to a stated target?',
    features: [{
      feature: 'temperature_mean',
      role: 'required',
      weight: 1,
      weightRationale: 'Unit-test fixture; not a scientific weight.',
      comparison: { method: 'target_value', target: 273.15, unit: 'K', tolerance: { value: 10, basis: 'researcher_supplied' } },
      targetStatus: 'researcher_supplied',
      targetSource: { name: 'Synthetic unit-test fixture', url: null }
    }],
    hardConstraints: [],
    minimumEvidence: { minWeightedCoverage: 1, minScoredFeatures: 1, requireAllRequired: true },
    missingDataPolicy: { policy: 'not_scored_report_coverage', description: 'Missing test values are never zero.' },
    caveats: ['Synthetic unit test only.']
  };
}

test('data core converts Celsius to Kelvin using an explicit unit rule', () => {
  const result = Core.convertValue('temperature_mean', 0, 'C');
  assert.equal(result.ok, true);
  assert.equal(result.value, 273.15);
  assert.equal(result.unit, 'K');
});

test('data core rejects an unknown unit rather than guessing', () => {
  const result = Core.convertValue('temperature_mean', 12, 'degrees-ish');
  assert.equal(result.ok, false);
});

test('data core preserves missing measurement as missing, not zero', () => {
  const result = Core.validateObservation(makeObservation({ measurement: { unit: 'C', missingReason: 'fixture intentionally omitted' } }));
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((issue) => issue.code === 'MISSING_VALUE'));
});

test('uncertainty module refuses to treat sample standard deviation as uncertainty of the mean without n', () => {
  const result = Uncertainty.toStandardUncertainty({ value: 2, type: 'standard_deviation' });
  assert.equal(result.ok, false);
  assert.match(result.reason, /sampleCount/);
});

test('uncertainty module only combines values when correlation is stated', () => {
  const result = Uncertainty.combine([{ c: 1, u: 2 }, { c: 1, u: 3 }], 'unknown');
  assert.equal(result.ok, false);
  assert.equal(result.upperBound, 5);
});

test('temporal module validates ISO dates and reports unknown time explicitly', () => {
  assert.equal(Temporal.isValidIso('2020-01-01'), true);
  assert.equal(Temporal.isValidIso('not-a-date'), false);
  assert.equal(Temporal.interval({ feature: 'temperature_mean' }).kind, 'unknown');
});

test('provenance hashes are deterministic SHA-256 fingerprints', () => {
  assert.equal(Provenance.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(Provenance.hashOf({ b: 2, a: 1 }), Provenance.hashOf({ a: 1, b: 2 }));
});

test('matching engine scores a valid derived observation reproducibly', () => {
  const input = {
    profile: makeProfile(),
    candidates: [{ id: 'candidate-a', name: 'Synthetic candidate A', observations: [makeObservation()] }],
    options: {}
  };
  const result = Matching.evaluate(input);
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].features[0].state, 'scored', JSON.stringify(result.results[0], null, 2));
  assert.equal(result.results[0].similarity.value, 1);
  assert.equal(result.ranking[0].candidateId, 'candidate-a');
});

test('matching engine does not rank missing evidence', () => {
  const result = Matching.evaluate({
    profile: makeProfile(),
    candidates: [{ id: 'candidate-missing', name: 'Missing fixture', observations: [] }],
    options: {}
  });
  assert.equal(result.ok, true);
  assert.equal(result.ranking.length, 0);
  assert.equal(result.results[0].status, 'insufficient_evidence');
  assert.equal(result.results[0].similarity.value, null);
});

test('matching engine blocks simulated observations by default', () => {
  const simulated = makeObservation({ id: 'TEST.SIM.001', dataStatus: 'simulated', synthetic: true });
  const result = Matching.evaluate({
    profile: makeProfile(),
    candidates: [{ id: 'candidate-simulated', name: 'Simulated fixture', observations: [simulated] }],
    options: {}
  });
  assert.equal(result.ranking.length, 0);
  assert.equal(result.results[0].similarity.value, null);
});

test('mission profile library clearly exposes illustrative templates', () => {
  const profile = Profiles.get('mars-cold-arid-terrain-ops');
  assert.ok(profile);
  assert.equal(typeof profile.profileId, 'string');
  assert.ok(['illustrative_template', 'researcher_supplied', 'verified'].includes(profile.status));
});

test('report exports are deterministic for identical analysis input', () => {
  const analysis = Matching.evaluate({
    profile: makeProfile(),
    candidates: [{ id: 'candidate-report', name: 'Report fixture', observations: [makeObservation()] }],
    options: {}
  });
  const a = Report.toJSON(analysis);
  const b = Report.toJSON(analysis);
  assert.equal(a, b);
  assert.match(a, /unit-test-temperature-profile/);
});

test('terrain parser accepts a valid geographic ASCII grid and preserves dimensions', () => {
  const ascii = [
    'ncols 3',
    'nrows 3',
    'xllcorner -0.0015',
    'yllcorner -0.0015',
    'cellsize 0.001',
    'NODATA_value -9999',
    '1 2 3',
    '4 5 6',
    '7 8 9'
  ].join('\n');
  const result = Terrain.parseAscGrid(ascii, { body: 'Mars', dataset: 'synthetic test fixture' });
  assert.equal(result.ok, true);
  assert.equal(result.grid.ncols, 3);
  assert.equal(result.grid.nrows, 3);
  assert.equal(result.grid.z[4], 5);
});

test('terrain parser rejects projected coordinate ranges', () => {
  const ascii = [
    'ncols 2', 'nrows 2', 'xllcorner 500000', 'yllcorner 1000000',
    'cellsize 30', 'NODATA_value -9999', '1 2', '3 4'
  ].join('\n');
  const result = Terrain.parseAscGrid(ascii, { body: 'Mars' });
  assert.equal(result.ok, false);
  assert.match(result.error, /geographic degrees/);
});

test('terrain analysis derives the expected slope of a synthetic plane', () => {
  const n = 9;
  const cell = 0.001;
  const rows = [];
  for (let row = 0; row < n; row++) {
    const values = [];
    for (let col = 0; col < n; col++) values.push((col - 4) * 10);
    rows.push(values.join(' '));
  }
  const ascii = [
    'ncols 9', 'nrows 9', 'xllcorner -0.0045', 'yllcorner -0.0045',
    'cellsize 0.001', 'NODATA_value -9999', ...rows
  ].join('\n');
  const parsed = Terrain.parseAscGrid(ascii, { body: 'Mars', dataset: 'synthetic planar fixture' });
  assert.equal(parsed.ok, true);
  const result = Terrain.analysePlanetSite(
    { id: 'plane', name: 'Synthetic plane', lat: 0, lon: 0, radiusKm: 0.2 },
    parsed.grid,
    { body: 'Mars', dataset: 'synthetic planar fixture', radiusM: Terrain.RADII.Mars },
    { minCoverage: 0.9, stride: 1, now: '2026-12-08' }
  );
  assert.equal(result.status, 'ok');
  assert.equal(result.coverage.fraction, 1);
  assert.ok(result.calculated.mean_slope_deg !== null);
  const cellWidth = Terrain.RADII.Mars * cell * Math.PI / 180;
  const expected = Math.atan(10 / cellWidth) * 180 / Math.PI;
  assert.ok(Math.abs(result.calculated.mean_slope_deg - expected) < 0.05,
    'expected ' + expected + '°, got ' + result.calculated.mean_slope_deg + '°');
});

test('terrain tile naming and invalid HGT byte length are checked', () => {
  assert.deepEqual(Terrain.parseTileName('NASADEM_HGT_n24w070.hgt'), { lat0: 24, lon0: -70 });
  assert.equal(Terrain.parseTileName('not-a-tile.hgt'), null);
  const invalid = Terrain.parseHgt(new ArrayBuffer(12), 'n24w070.hgt');
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /3601 x 3601/);
});

test('global planetary grids wrap longitude across the 0/360-degree seam', () => {
  const rows = Array.from({ length: 11 }, () => Array(360).fill('0').join(' '));
  const ascii = [
    'ncols 360', 'nrows 11', 'xllcorner 0', 'yllcorner -5.5',
    'cellsize 1', 'NODATA_value -9999', ...rows
  ].join('\\n');
  const parsed = Terrain.parseAscGrid(ascii, { body: 'Moon', dataset: 'synthetic global seam fixture' });
  assert.equal(parsed.ok, true);
  const result = Terrain.analysePlanetSite(
    { id: 'seam', name: 'Longitude seam fixture', lat: 0, lon: 0.5, radiusKm: 100 },
    parsed.grid,
    { body: 'Moon', dataset: 'synthetic global seam fixture', radiusM: Terrain.RADII.Moon },
    { minCoverage: 0.9, stride: 1, now: '2026-12-08' }
  );
  assert.equal(result.status, 'ok');
  assert.equal(result.coverage.fraction, 1);
  assert.equal(result.coverage.missingTileCells, 0);
});
