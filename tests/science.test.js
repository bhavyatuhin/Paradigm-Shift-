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

function makePlanetMeta(body = 'Mars', dataset = 'Synthetic planetary DEM', datasetId = 'TEST-PLANET-DEM') {
  return {
    body,
    dataset,
    datasetId,
    version: 'test-fixture-v1',
    sourceUrl: 'https://example.org/test-planet-dem',
    coordinateSystem: 'IAU test coordinate system',
    latitudeType: 'planetocentric',
    longitudeDirection: 'east',
    valueUnit: 'm',
    verticalDatum: 'test body reference datum',
    radiusM: body === 'Moon' ? Terrain.RADII.Moon : Terrain.RADII.Mars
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
  assert.equal(result.ranking.length, 0, 'researcher-supplied profile is not a verified scientific ranking');
  assert.equal(result.scenarioRanking[0].candidateId, 'candidate-a');
});

test('verified profiles cannot rank evidence with unknown measurement uncertainty or missing time support', () => {
  const profile = makeProfile();
  profile.status = 'verified';
  profile.features[0].targetStatus = 'verified';
  profile.features[0].comparison.tolerance.basis = 'verified';
  const unknownUncertainty = makeObservation();
  const result = Matching.evaluate({
    profile,
    candidates: [{ id: 'unknown-uncertainty', observations: [unknownUncertainty] }],
    options: {}
  });
  assert.equal(result.results[0].status, 'preliminary');
  assert.equal(result.ranking.length, 0);
  assert.equal(result.scenarioRanking.length, 1);

  profile.features[0].requiresTimePeriod = true;
  const noPeriod = makeObservation({
    id: 'TEST.NO.PERIOD.001',
    time: undefined,
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' }
  });
  const periodResult = Matching.evaluate({
    profile,
    candidates: [{ id: 'unknown-time-support', observations: [noPeriod] }],
    options: {}
  });
  assert.equal(periodResult.results[0].features[0].state, 'time_support_unknown');
  assert.equal(periodResult.results[0].similarity.value, null);
});

test('matching engine separates verified rankings from preliminary scenario orderings', () => {
  const profile = makeProfile();
  const observation = makeObservation({
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' }
  });
  const scenario = Matching.evaluate({
    profile,
    candidates: [{ id: 'scenario-only', observations: [observation] }],
    options: {}
  });
  assert.equal(scenario.results[0].status, 'preliminary');
  assert.equal(scenario.ranking.length, 0);
  assert.equal(scenario.scenarioRanking.length, 1);

  profile.status = 'verified';
  profile.features[0].targetStatus = 'verified';
  profile.features[0].comparison.tolerance.basis = 'verified';
  const verified = Matching.evaluate({
    profile,
    candidates: [{ id: 'verified-profile', observations: [observation] }],
    options: {}
  });
  assert.equal(verified.results[0].status, 'ranked');
  assert.equal(verified.ranking.length, 1);
  assert.equal(verified.scenarioRanking.length, 0);
});

test('sensitivity analysis works on scenario orderings without calling them scientific rankings', () => {
  const profile = makeProfile();
  profile.features.push({
    feature: 'aridity_index', role: 'required', weight: 1,
    weightRationale: 'Synthetic unit-test fixture only.',
    comparison: { method: 'target_value', target: 1, unit: '1', tolerance: { value: 0.5, basis: 'researcher_supplied' } },
    targetStatus: 'researcher_supplied'
  });
  const candidates = [
    { id: 'scenario-a', observations: [makeObservation(), makeObservation({ id: 'TEST.ARID.A.001', feature: 'aridity_index', measurement: { value: 1, unit: '1', method: 'synthetic unit-test fixture; aridity index definition held constant' } })] },
    { id: 'scenario-b', observations: [makeObservation({ id: 'TEST.TEMP.B.001', measurement: { value: 10, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' } }), makeObservation({ id: 'TEST.ARID.B.001', feature: 'aridity_index', measurement: { value: 1.5, unit: '1', method: 'synthetic unit-test fixture; aridity index definition held constant' } })] }
  ];
  const baseline = Matching.evaluate({ profile, candidates, options: {} });
  assert.equal(baseline.scenarioRanking.length, 2, JSON.stringify(baseline.results.map((r) => ({
    id: r.candidateId, status: r.status, features: r.features.map((f) => ({ feature: f.feature, state: f.state, reason: f.reason }))
  }))));
  const result = Matching.sensitivity({ profile, candidates, options: {} });
  assert.equal(result.available, true, JSON.stringify(result));
  assert.equal(result.baselineOrderType, 'preliminary_scenario_ordering');
  assert.equal(result.baseline.length, 2);
});

test('native or unmasked terrain summaries cannot enter scientific ranking or hard constraints', () => {
  const profile = makeProfile();
  profile.status = 'verified';
  profile.features[0].feature = 'slope';
  profile.features[0].targetStatus = 'verified';
  profile.features[0].comparison = {
    method: 'target_value', target: 5, unit: 'deg',
    tolerance: { value: 1, basis: 'verified' }
  };
  profile.hardConstraints = [{
    id: 'SLOPE-LIMIT', feature: 'slope', op: '<=', value: 10, unit: 'deg',
    status: 'verified', rationale: 'Synthetic test fixture only.'
  }];
  const sourceFiles = [
    { file: 'tile.hgt', sha256: 'a'.repeat(64) },
    { file: 'tile.num', sha256: 'b'.repeat(64) }
  ];
  const base = {
    feature: 'slope',
    measurement: { value: 5, unit: 'deg', method: 'Horn 3x3 slope on common metric grid; output spacing 500 m' },
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'deg' },
    spatialResolution: { value: 500, unit: 'm', axisValues: { x: 500, y: 500 } },
    provenance: {
      sourceName: 'NASADEM test fixture', datasetId: 'NASADEM_HGT.001',
      sourceUrl: 'https://doi.org/10.5067/MEASURES/NASADEM/NASADEM_HGT.001',
      verticalDatum: 'EGM96 geoid', numLayerLoaded: true, sourceFiles
    }
  };
  const nativeOnly = Matching.evaluate({
    profile,
    candidates: [{ id: 'native-only', observations: [makeObservation(base)] }],
    options: {}
  });
  assert.equal(nativeOnly.ranking.length, 0);
  assert.equal(nativeOnly.results[0].features[0].state, 'source_quality_unknown');
  assert.equal(nativeOnly.results[0].missionSuitability.constraints[0].status, 'not_assessable');

  const commonGrid = Matching.evaluate({
    profile,
    candidates: [{
      id: 'common-grid',
      observations: [makeObservation({
        ...base,
        provenance: {
          ...base.provenance,
          resampling: {
            method: 'area-weighted mean of source elevation cells by rectangular overlap in a local tangent plane',
            outputSpacingM: 500, minSourceCoverage: 0.9,
            qualityPolicy: 'NASADEM_NUM_SRTM_1_23_ONLY'
          }
        }
      })]
    }],
    options: {}
  });
  assert.equal(commonGrid.ranking.length, 1);
  assert.equal(commonGrid.results[0].features[0].state, 'scored');
  assert.equal(commonGrid.results[0].missionSuitability.constraints[0].status, 'satisfied');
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

test('hard constraints use the full measurement uncertainty interval', () => {
  function run(value, uncertainty) {
    const profile = makeProfile();
    profile.hardConstraints = [{
      id: 'maximum-temperature', feature: 'temperature_mean', op: '<=',
      value: 5, unit: 'C', status: 'researcher_supplied',
      rationale: 'Synthetic test boundary only.'
    }];
    const observation = makeObservation({
      id: 'TEST.CONSTRAINT.001',
      measurement: { value, unit: 'C', method: 'synthetic constraint test; 2 m air temperature' },
      uncertainty: uncertainty === null ? undefined : { value: uncertainty, type: 'standard_uncertainty', unit: 'C' }
    });
    return Matching.evaluate({
      profile,
      candidates: [{ id: 'constraint-candidate', observations: [observation] }],
      options: { intervalK: 2 }
    }).results[0].missionSuitability.constraints[0];
  }

  assert.equal(run(4, 1).status, 'not_assessable',
    'interval [2, 6] crosses the 5 C upper limit');
  assert.equal(run(2, 1).status, 'satisfied',
    'interval [0, 4] is fully within the upper limit');
  assert.equal(run(8, 1).status, 'violated',
    'interval [6, 10] is fully beyond the upper limit');
  assert.equal(run(2, null).status, 'not_assessable',
    'unknown uncertainty is never treated as zero for a hard-constraint decision');
});

test('hard constraints do not treat synthetic flags as real evidence', () => {
  const profile = makeProfile();
  profile.hardConstraints = [{
    id: 'maximum-temperature', feature: 'temperature_mean', op: '<=',
    value: 5, unit: 'C', status: 'researcher_supplied',
    rationale: 'Synthetic test boundary only.'
  }];
  const observation = makeObservation({
    id: 'TEST.CONSTRAINT.SYNTHETIC.001',
    synthetic: true,
    dataStatus: 'observed'
  });
  const result = Matching.evaluate({
    profile,
    candidates: [{ id: 'synthetic-constraint-candidate', observations: [observation] }],
    options: {}
  });
  assert.equal(result.results[0].missionSuitability.constraints[0].status, 'not_assessable');
});

test('hard constraints refuse to choose between conflicting or uncheckable observations', () => {
  const profile = makeProfile();
  profile.hardConstraints = [{
    id: 'maximum-temperature', feature: 'temperature_mean', op: '<=',
    value: 5, unit: 'C', status: 'researcher_supplied',
    rationale: 'Synthetic test boundary only.'
  }];
  const first = makeObservation({ id: 'TEST.CONSTRAINT.A.001', measurement: { value: 0, unit: 'C', method: 'synthetic fixture' } });
  const second = makeObservation({ id: 'TEST.CONSTRAINT.B.001', measurement: { value: 20, unit: 'C', method: 'synthetic fixture' } });
  const result = Matching.evaluate({
    profile,
    candidates: [{ id: 'conflicting-constraint-candidate', observations: [first, second] }],
    options: {}
  });
  assert.equal(result.results[0].missionSuitability.constraints[0].status, 'not_assessable');
  assert.match(result.results[0].missionSuitability.constraints[0].reason, /cannot be checked for consistency/);
});

test('mission profile library clearly exposes illustrative templates', () => {
  const profile = Profiles.get('mars-cold-arid-terrain-ops');
  assert.ok(profile);
  assert.equal(typeof profile.profileId, 'string');
  assert.ok(['illustrative_template', 'researcher_supplied', 'verified'].includes(profile.status));
});

test('Mars climate templates refuse Earth-to-Mars temperature and aridity scoring', () => {
  const earthTemperature = makeObservation({
    id: 'TEST.EARTH.TEMP.001',
    feature: 'temperature_mean',
    measurement: { value: 214, unit: 'K', method: '2 m air temperature; synthetic unit-test fixture' }
  });
  const earthAridity = makeObservation({
    id: 'TEST.EARTH.ARIDITY.001',
    feature: 'aridity_index',
    measurement: { value: 0.02, unit: '1', method: 'UNEP precipitation / potential evapotranspiration; synthetic unit-test fixture' }
  });
  const candidates = [{
    id: 'candidate-cross-world-climate',
    name: 'Synthetic Earth climate candidate',
    observations: [earthTemperature, earthAridity]
  }];

  for (const profileId of ['mars-cold-terrain-demo', 'mars-cold-arid-terrain-ops']) {
    const profile = Profiles.get(profileId);
    const result = Matching.evaluate({ profile, candidates, options: {} });
    assert.equal(result.ok, true, JSON.stringify(result.errors || []));
    assert.equal(result.ranking.length, 0, 'incomparable climate measurands must never create a Mars ranking');
    const temperature = result.results[0].features.find((feature) => feature.feature === 'temperature_mean');
    assert.equal(temperature.state, 'unavailable');
    assert.match(temperature.reason, /different measurands|matched Mars\/Earth thermal dataset/);
    assert.deepEqual(profile.hardConstraints, [], 'the incompatible temperature value must not be enforced as a hard constraint');

    if (profileId === 'mars-cold-arid-terrain-ops') {
      const aridity = result.results[0].features.find((feature) => feature.feature === 'aridity_index');
      assert.equal(aridity.state, 'unavailable');
      assert.match(aridity.reason, /not a validated Mars dryness measurand/);
    }
  }
});

test('anisotropic angular grid resolution is validated and included in support identity', () => {
  const valid = makeObservation({
    spatialResolution: { value: 0.5, unit: 'deg', axisValues: { latitude: 0.5, longitude: 0.625 } }
  });
  assert.equal(Core.validateObservation(valid).status, 'valid');
  const invalid = makeObservation({
    spatialResolution: { value: 0.5, unit: 'deg', axisValues: { latitude: 0.5 } }
  });
  assert.equal(Core.validateObservation(invalid).status, 'invalid');
  assert.ok(Core.validateObservation(invalid).errors.some((e) => e.code === 'INVALID_RESOLUTION_AXES'));

  const profile = makeProfile();
  const a = makeObservation({
    spatialResolution: { value: 0.5, unit: 'deg', axisValues: { latitude: 0.5, longitude: 0.625 } },
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' }
  });
  const b = makeObservation({
    id: 'TEST.AXES.002',
    spatialResolution: { value: 0.5, unit: 'deg', axisValues: { latitude: 0.5, longitude: 0.5 } },
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' }
  });
  const result = Matching.evaluate({
    profile,
    candidates: [{ id: 'different-angular-grid', observations: [a, b] }],
    options: {}
  });
  assert.equal(result.results[0].features[0].state, 'incomparable_observations');
});

test('matching engine only tests conflicts for observations with identical declared support', () => {
  const profile = makeProfile();
  const base = makeObservation({ uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' } });
  const sameSupport = makeObservation({
    id: 'TEST.OBS.002',
    measurement: { value: 20, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' },
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' }
  });
  let result = Matching.evaluate({ profile, candidates: [{ id: 'same-support', observations: [base, sameSupport] }], options: {} });
  assert.equal(result.results[0].features[0].state, 'conflict');

  const differentPeriod = makeObservation({
    id: 'TEST.OBS.003', time: { start: '2005-01-01', end: '2014-12-31' },
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' }
  });
  result = Matching.evaluate({ profile, candidates: [{ id: 'different-period', observations: [base, differentPeriod] }], options: {} });
  assert.equal(result.results[0].features[0].state, 'incomparable_observations');
  assert.equal(result.results[0].similarity.value, null);

  const differentScale = makeObservation({
    id: 'TEST.OBS.004', spatialResolution: { value: 1000, unit: 'm' },
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' }
  });
  result = Matching.evaluate({ profile, candidates: [{ id: 'different-scale', observations: [base, differentScale] }], options: {} });
  assert.equal(result.results[0].features[0].state, 'incomparable_observations');

  const unknownSupport = makeObservation({
    id: 'TEST.OBS.005', location: { latitude: 0, longitude: 0 },
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' }
  });
  result = Matching.evaluate({ profile, candidates: [{ id: 'unknown-support', observations: [base, unknownSupport] }], options: {} });
  assert.equal(result.results[0].features[0].state, 'incomparable_observations');
  assert.match(result.results[0].features[0].reason, /lack the metadata/);
});

test('matching engine refuses to select a consistent replicate without an aggregation model', () => {
  const profile = makeProfile();
  const first = makeObservation({
    id: 'TEST.REPLICATE.A.001',
    measurement: { value: 10, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' },
    uncertainty: { value: 1, type: 'standard_uncertainty', unit: 'C' }
  });
  const second = makeObservation({
    id: 'TEST.REPLICATE.B.001',
    measurement: { value: 10.2, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' },
    uncertainty: { value: 1, type: 'standard_uncertainty', unit: 'C' }
  });
  const result = Matching.evaluate({
    profile,
    candidates: [{ id: 'consistent-replicates', observations: [first, second] }],
    options: {}
  });
  const feature = result.results[0].features[0];
  assert.equal(feature.state, 'incomparable_observations');
  assert.equal(feature.observation, undefined, 'the engine must not expose a preferred record as the chosen value');
  assert.deepEqual(feature.observationIds, ['TEST.REPLICATE.A.001', 'TEST.REPLICATE.B.001']);
  assert.match(feature.reason, /no aggregation model or covariance information/);
  assert.equal(result.results[0].similarity.value, null);
});

test('matching engine blocks scoring when replicate consistency cannot be assessed', () => {
  const profile = makeProfile();
  const first = makeObservation({
    id: 'TEST.REPLICATE.UNKNOWN.A.001',
    measurement: { value: 10, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' },
    uncertainty: { value: 1, type: 'standard_uncertainty', unit: 'C' }
  });
  const second = makeObservation({
    id: 'TEST.REPLICATE.UNKNOWN.B.001',
    measurement: { value: 10.2, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' }
  });
  const result = Matching.evaluate({
    profile,
    candidates: [{ id: 'unknown-consistency-replicates', observations: [first, second] }],
    options: {}
  });
  const candidate = result.results[0];
  const feature = candidate.features[0];
  assert.equal(feature.state, 'incomparable_observations');
  assert.equal(feature.observation, undefined, 'an unresolved replicate must not leak the preferred observation');
  assert.deepEqual(feature.observationIds, ['TEST.REPLICATE.UNKNOWN.A.001', 'TEST.REPLICATE.UNKNOWN.B.001']);
  assert.ok(feature.flags.includes('observation_consistency_unknown'));
  assert.match(feature.reason, /consistency cannot be checked/);
  assert.equal(feature.closeness, undefined);
  assert.equal(feature.contribution, undefined);
  assert.equal(candidate.similarity.value, null);
  assert.equal(candidate.evidenceCoverage.scored, 0);
});

test('hard constraints do not use one arbitrarily selected consistent replicate', () => {
  const profile = makeProfile();
  profile.hardConstraints = [{
    id: 'maximum-temperature', feature: 'temperature_mean', op: '<=',
    value: 20, unit: 'C', status: 'researcher_supplied',
    rationale: 'Synthetic test boundary only.'
  }];
  const observations = [10, 10.2].map((value, index) => makeObservation({
    id: 'TEST.REPLICATE.CONSTRAINT.' + index,
    measurement: { value, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' },
    uncertainty: { value: 1, type: 'standard_uncertainty', unit: 'C' }
  }));
  const result = Matching.evaluate({
    profile,
    candidates: [{ id: 'replicate-constraint', observations }],
    options: {}
  });
  assert.equal(result.results[0].missionSuitability.constraints[0].status, 'not_assessable');
  assert.match(result.results[0].missionSuitability.constraints[0].reason, /no declared aggregation model/);
});

test('terrain distribution distances enter candidate analysis as independent evidence, never as score inputs', () => {
  const profile = makeProfile();
  const observations = [makeObservation({
    uncertainty: { value: 0.1, type: 'standard_uncertainty', unit: 'C' }
  })];
  const baseline = Matching.evaluate({
    profile,
    candidates: [{ id: 'distribution-candidate', observations }],
    options: {}
  });
  const evidence = {
    slope: {
      ok: true, state: 'comparable_distribution_distance', metric: 'slope', unit: 'deg',
      wasserstein1: 1.25, medianDifference: 0.3, sampleCounts: [100, 110],
      bodies: ['Earth', 'Mars'], sourceDatasets: ['NASADEM', 'MOLA'],
      footprintRadiusM: 1000, support: { derivativeBaselineXM: 500, derivativeBaselineYM: 500, outputSampleSpacingM: { x: 500, y: 500 } },
      method: '21-quantile empirical Wasserstein-1 approximation',
      interpretation: 'Physical distance only; not a probability or similarity score.'
    },
    ruggedness: {
      ok: false, state: 'source_quality_unverified',
      reason: 'Planetary count-mask provenance is not verified.'
    }
  };
  const integrated = Matching.evaluate({
    profile,
    candidates: [{ id: 'distribution-candidate', observations, terrainDistributionEvidence: evidence }],
    options: {}
  });
  const result = integrated.results[0];
  assert.equal(integrated.engine.version, '0.2.0');
  assert.equal(integrated.engine.resultSchema, '1.1');
  assert.equal(Report.VERSION, '0.2.0');
  assert.equal(result.terrainDistributionEvidence.role, 'independent_diagnostic_not_scored');
  assert.equal(result.terrainDistributionEvidence.slope.wasserstein1, 1.25);
  assert.equal(result.terrainDistributionEvidence.ruggedness.state, 'source_quality_unverified');
  assert.equal(result.similarity.value, baseline.results[0].similarity.value);
  assert.deepEqual(integrated.ranking, baseline.ranking);
  assert.deepEqual(integrated.scenarioRanking, baseline.scenarioRanking);
  assert.equal(integrated.inputFingerprint === baseline.inputFingerprint, false,
    'distribution evidence must be part of the reproducibility fingerprint');

  const report = Report.buildReport(integrated);
  const json = Report.toJSON(report);
  const csv = Report.terrainDistributionRowsCSV(integrated);
  assert.match(json, /independent_diagnostic_not_scored/);
  assert.match(json, /1.25/);
  assert.match(csv, /comparable_distribution_distance/);
  assert.match(csv, /1.25/);
  assert.match(csv, /source_quality_unverified/);
  assert.match(csv, /Planetary count-mask provenance is not verified/);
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

test('report exports preserve unresolved replicate consistency without exporting a chosen observation', () => {
  const first = makeObservation({
    id: 'TEST.REPORT.REPLICATE.A.001',
    measurement: { value: 10, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' },
    uncertainty: { value: 1, type: 'standard_uncertainty', unit: 'C' }
  });
  const second = makeObservation({
    id: 'TEST.REPORT.REPLICATE.B.001',
    measurement: { value: 10.2, unit: 'C', method: 'synthetic unit-test fixture; 2 m air temperature' }
  });
  const analysis = Matching.evaluate({
    profile: makeProfile(),
    candidates: [{ id: 'candidate-report-unknown-consistency', observations: [first, second] }],
    options: {}
  });
  const report = Report.buildReport(analysis);
  const json = Report.toJSON(report);
  const csv = Report.featureRowsCSV(analysis);
  assert.match(json, /observation_consistency_unknown/);
  assert.match(json, /consistency cannot be checked/);
  assert.match(json, /TEST.REPORT.REPLICATE.A.001/);
  assert.match(json, /TEST.REPORT.REPLICATE.B.001/);
  assert.match(csv, /observation_consistency_unknown/);
  assert.match(csv, /consistency cannot be checked/);
  assert.match(csv, /incomparable_observations/);
  assert.doesNotMatch(csv, /TEST\.REPORT\.REPLICATE\.A\.001/);
  assert.doesNotMatch(csv, /TEST\.REPORT\.REPLICATE\.B\.001/);
});

test('common-grid NASADEM resampling excludes non-SRTM fill classes and requires NUM', () => {
  const site = { id: 'mask-test', name: 'NUM mask test', lat: 0, lon: 0, radiusKm: 0.2 };
  const source = {
    stepDeg: 0.0001,
    hasNum: true,
    qualityClassType: 'NASADEM_NUM',
    names: ['synthetic-NASADEM-tile'],
    cellSize: () => ({ dx: 10, dy: 10 }),
    locate: (lat, lon) => ({ gi: Math.round(lat / 0.0001), gj: Math.round(lon / 0.0001) }),
    centerOf: (gi, gj) => ({ lat: gi * 0.0001, lon: gj * 0.0001 }),
    sampler: (gi, gj) => {
      const isFill = gi === 0 && gj === 0;
      return { v: isFill ? 1000 : 10, num: isFill ? 41 : 1 };
    },
    prov: () => ({ body: 'Earth', dataset: 'synthetic test only' })
  };
  const result = Terrain.resampleGrid(site, source, {
    outputSpacingM: 40, minSourceCoverage: 0.9, minCoverage: 0.9
  });
  assert.equal(result.ok, true, result.error);
  const centre = result.grid.sampler(0, 0);
  assert.equal(centre.v, 10, 'the high-valued PRISM/GDEM fill class must not enter the SRTM-only average');
  assert.equal(centre.numCounts['41'], 1);
  assert.ok(centre.numCounts['1'] > 0);
  assert.ok(centre.sourceCoverage >= 0.9);

  const withoutNum = Terrain.resampleGrid(site, { ...source, hasNum: false }, {
    outputSpacingM: 40, minSourceCoverage: 0.9, minCoverage: 0.9
  });
  assert.equal(withoutNum.ok, false);
  assert.match(withoutNum.error, /matching .NUM quality tile/);
});

test('terrain distribution comparison rejects planetary DEMs without checksum-backed quality masks', () => {
  const quantiles = { sampleCount: 21, probabilities: Array.from({ length: 21 }, (_, i) => i / 20), values: Array.from({ length: 21 }, (_, i) => i) };
  const result = {
    status: 'ok',
    calculated: { distributions: { slope_deg: quantiles, tri_m: quantiles } },
    provenance: {
      body: 'Mars',
      footprintRadiusM: 1000,
      slopeBaselineXM: 500,
      slopeBaselineYM: 500,
      outputSampleSpacingM: { x: 500, y: 500 },
      resampling: { method: 'area-weighted mean of source elevation cells by rectangular overlap in a local tangent plane', minSourceCoverage: 0.9 },
      countMask: null,
      sourceFiles: []
    }
  };
  assert.equal(Terrain.compareTerrainDistributions(result, result, 'slope').state, 'source_quality_unverified');
});

test('terrain distributions compare only after physical support and footprint alignment', () => {
  function plane(multiplier) {
    const n = 151, cell = 0.0002, half = n * cell / 2;
    const rows = [];
    for (let row = 0; row < n; row++) {
      const values = [];
      for (let col = 0; col < n; col++) values.push(String(multiplier * (col - 75) * 2));
      rows.push(values.join(' '));
    }
    const ascii = [
      'ncols 151', 'nrows 151',
      'xllcorner ' + (-half), 'yllcorner ' + (-half),
      'cellsize ' + cell, 'NODATA_value -9999', ...rows
    ].join('\n');
    return Terrain.parseAscGrid(ascii, { body: 'Mars', dataset: 'synthetic distribution fixture' });
  }
  const meta = makePlanetMeta('Mars', 'synthetic distribution fixture', 'TEST-DISTRIBUTION');
  meta.manifest = {
    countMask: { countProductId: 'TEST-COUNT-MASK', minimumObservationsPerBin: 1, validFraction: 1 },
    sourceFiles: [{ file: 'synthetic-test-source.img', sha256: 'a'.repeat(64) }],
    limitations: []
  };
  const site = { id: 'distribution', name: 'Synthetic distribution site', lat: 0, lon: 0, radiusKm: 0.5 };
  const aGrid = plane(1), bGrid = plane(2);
  assert.equal(aGrid.ok, true, aGrid.error);
  assert.equal(bGrid.ok, true, bGrid.error);
  const opts = { minCoverage: 0.9, minSourceCoverage: 0.9, outputSpacingM: 100, baselineM: 100 };
  const a = Terrain.analysePlanetSiteAtScale(site, aGrid.grid, meta, opts);
  const b = Terrain.analysePlanetSiteAtScale(site, bGrid.grid, meta, opts);
  assert.equal(a.status, 'ok', JSON.stringify(a.reasons));
  assert.equal(b.status, 'ok', JSON.stringify(b.reasons));
  assert.equal(a.provenance.outputSampleSpacingM.x, 100);
  assert.equal(a.provenance.resampling.outputSpacingM, 100);
  assert.ok(a.coverage.meanSourceCellCoverage >= 0.9);
  assert.equal(a.direct, null, 'resampled centre values must not be labelled as raw dataset values');
  assert.equal(a.calculated.distributions.slope_deg.values.length, 21);
  const compared = Terrain.compareTerrainDistributions(a, b, 'slope');
  assert.equal(compared.ok, true, JSON.stringify(compared));
  assert.ok(compared.wasserstein1 > 0);
  assert.equal(compared.unit, 'deg');
  const otherFootprint = Terrain.analysePlanetSiteAtScale(
    { ...site, radiusKm: 0.6 }, bGrid.grid, meta, opts
  );
  assert.equal(Terrain.compareTerrainDistributions(a, otherFootprint, 'slope').state, 'incompatible_footprint');
  const otherScale = Terrain.analysePlanetSiteAtScale(site, bGrid.grid, meta, { ...opts, baselineM: 200 });
  assert.equal(Terrain.compareTerrainDistributions(a, otherScale, 'slope').state, 'incompatible_spatial_support');
  const tooFine = Terrain.analysePlanetSiteAtScale(site, bGrid.grid, meta, { ...opts, outputSpacingM: 1 });
  assert.equal(tooFine.status, 'incompatible_resolution');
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
  assert.equal(parsed.ok, true, parsed.error);
  const result = Terrain.analysePlanetSite(
    { id: 'plane', name: 'Synthetic plane', lat: 0, lon: 0, radiusKm: 0.2 },
    parsed.grid,
    makePlanetMeta('Mars', 'synthetic planar fixture', 'TEST-PLANAR-MARS'),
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

test('NASADEM NUM error flag 255 is not counted as interpolation', () => {
  const centerRow = 1800;
  const centerCol = 1800;
  const centerIndex = centerRow * Terrain.N + centerCol;
  const z = new Proxy({}, {
    get: (_target, key) => /^\d+$/.test(String(key)) ? 100 : undefined
  });
  const num = new Proxy({}, {
    get: (_target, key) => {
      if (!/^\d+$/.test(String(key))) return undefined;
      const index = Number(key);
      if (index === centerIndex) return 250;
      if (index === centerIndex + 1) return 251;
      if (index === centerIndex + 2) return 255;
      return 1;
    }
  });
  const result = Terrain.analyseSite(
    { id: 'num-flags', name: 'NUM quality fixture', lat: 0.5, lon: 0.5, radiusKm: 0.07 },
    [{ lat0: 0, lon0: 0, z, num, name: 'n00e000.hgt' }],
    { minCoverage: 0.9, now: '2026-12-08' }
  );
  assert.equal(result.status, 'ok');
  assert.equal(result.coverage.numClassCounts['250'], 1);
  assert.equal(result.coverage.numClassCounts['251'], 1);
  assert.equal(result.coverage.numClassCounts['255'], 1);
  assert.equal(result.coverage.numErrorCells, 1);
  assert.ok(Math.abs(result.coverage.interpolatedFraction - 2 / (result.coverage.expected - 1)) < 1e-12);
  assert.ok(Math.abs(result.coverage.numErrorFraction - 1 / result.coverage.expected) < 1e-12);
  assert.ok(result.reasons.some((reason) => /ERROR \(255\)/.test(reason)));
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
  ].join('\n');
  const parsed = Terrain.parseAscGrid(ascii, { body: 'Moon', dataset: 'synthetic global seam fixture' });
  assert.equal(parsed.ok, true);
  const result = Terrain.analysePlanetSite(
    { id: 'seam', name: 'Longitude seam fixture', lat: 0, lon: 0.5, radiusKm: 100 },
    parsed.grid,
    makePlanetMeta('Moon', 'synthetic global seam fixture', 'TEST-GLOBAL-MOON'),
    { minCoverage: 0.9, stride: 1, now: '2026-12-08' }
  );
  assert.equal(result.status, 'ok');
  assert.equal(result.coverage.fraction, 1);
  assert.equal(result.coverage.missingTileCells, 0);
});

test('diurnal coverage rejects invalid local-solar-time values without crashing', () => {
  const observations = [
    { time: { localSolarTime: 0 } },
    { time: { localSolarTime: 23.999 } },
    { time: { localSolarTime: 24 } },
    { time: { localSolarTime: -0.001 } },
    { time: { localSolarTime: null } }
  ];
  const result = Temporal.diurnalCoverage(observations, 4);
  assert.equal(result.bins[0].count, 1);
  assert.equal(result.bins[5].count, 1);
  assert.equal(result.invalidLocalTime, 2);
  assert.equal(result.unknownLocalTime, 1);
  for (const invalidBin of [0, -1, 1.5, 25, NaN]) {
    assert.throws(() => Temporal.diurnalCoverage([], invalidBin), /positive integer divisor of 24/);
  }
});

test('season coverage rejects out-of-domain angles and invalid bin widths', () => {
  const observations = [
    { time: { season: { system: 'Ls', value: 0 } } },
    { time: { season: { system: 'Ls', value: 359.999 } } },
    { time: { season: { system: 'Ls', value: 360 } } },
    { time: { season: { system: 'Ls', value: -0.001 } } },
    { time: { season: { system: 'Ls', value: null } } },
    { time: { season: { system: 'Earth-season', value: 90 } } }
  ];
  const result = Temporal.seasonCoverage(observations, { binDeg: 30 });
  assert.equal(result.bins[0].count, 1);
  assert.equal(result.bins[11].count, 1);
  assert.equal(result.invalidSeason, 3);
  assert.equal(result.otherSystem, 1);
  assert.equal(result.unknownSeason, 0);
  for (const invalidBin of [0, -30, 2.5, 361, NaN]) {
    assert.throws(() => Temporal.seasonCoverage([], { binDeg: invalidBin }), /positive integer divisor of 360/);
  }
});

test('derived observations require a processing history', () => {
  const result = Core.validateObservation(makeObservation({ processingHistory: undefined }));
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((issue) => issue.code === 'DERIVED_WITHOUT_HISTORY'));
});

test('physical baseline selects independent strides for different native grid scales', () => {
  function constantGrid(n, cell, extent) {
    const rows = Array.from({ length: n }, () => Array(n).fill('0').join(' '));
    const half = extent;
    const ascii = [
      'ncols ' + n, 'nrows ' + n,
      'xllcorner ' + (-half), 'yllcorner ' + (-half),
      'cellsize ' + cell, 'NODATA_value -9999', ...rows
    ].join('\n');
    return Terrain.parseAscGrid(ascii, { body: 'Mars', dataset: 'synthetic scale fixture' });
  }
  const fine = constantGrid(101, 0.001, 0.0505);
  const coarse = constantGrid(101, 0.01, 0.505);
  assert.equal(fine.ok, true, fine.error);
  assert.equal(coarse.ok, true);
  const meta = makePlanetMeta('Mars', 'synthetic scale fixture', 'TEST-SCALE-MARS');
  const site = { id: 'scale', name: 'Scale fixture', lat: 0, lon: 0, radiusKm: 1.2 };
  const a = Terrain.analysePlanetSite(site, fine.grid, meta, { minCoverage: 0.9, baselineM: 500 });
  const b = Terrain.analysePlanetSite(site, coarse.grid, meta, { minCoverage: 0.9, baselineM: 500 });
  assert.equal(a.status, 'ok');
  assert.equal(b.status, 'ok');
  assert.ok(Math.abs(a.provenance.slopeBaselineM - 500) < 100);
  assert.ok(Math.abs(b.provenance.slopeBaselineM - 500) < 100);
  assert.notEqual(a.strideX, b.strideX);
  assert.equal(a.provenance.requestedSlopeBaselineM, 500);
  assert.ok(a.provenance.nativeCellSizeM.mean < b.provenance.nativeCellSizeM.mean);
});

test('physical baseline compensates for longitude convergence at high latitude', () => {
  const n = 101, cell = 0.001, half = 0.0505;
  const rows = Array.from({ length: n }, () => Array(n).fill('0').join(' '));
  const ascii = [
    'ncols 101', 'nrows 101',
    'xllcorner ' + (-half), 'yllcorner 59.9495',
    'cellsize 0.001', 'NODATA_value -9999', ...rows
  ].join('\n');
  const parsed = Terrain.parseAscGrid(ascii, { body: 'Mars', dataset: 'synthetic high-latitude fixture' });
  assert.equal(parsed.ok, true);
  const result = Terrain.analysePlanetSite(
    { id: 'highlat', name: 'High latitude fixture', lat: 60, lon: 0, radiusKm: 1.2 },
    parsed.grid,
    makePlanetMeta('Mars', 'synthetic high-latitude fixture', 'TEST-HIGHLAT-MARS'),
    { minCoverage: 0.9, baselineM: 500 }
  );
  assert.equal(result.status, 'ok');
  assert.notEqual(result.strideX, result.strideY);
  assert.ok(Math.abs(result.provenance.slopeBaselineXM - 500) < 50);
  assert.ok(Math.abs(result.provenance.slopeBaselineYM - 500) < 50);
});

test('planetary terrain observations preserve body, dataset, frame and scale provenance', () => {
  Terrain.registerFeatures(Core);
  const rows = Array.from({ length: 51 }, () => Array(51).fill('100').join(' '));
  const ascii = [
    'ncols 51', 'nrows 51', 'xllcorner -0.0255', 'yllcorner -0.0255',
    'cellsize 0.001', 'NODATA_value -9999', ...rows
  ].join('\n');
  const meta = {
    body: 'Mars',
    dataset: 'MOLA MEGDR 128 px/degree',
    datasetId: 'MOLA-MEGDR-128',
    coordinateSystem: 'Mars planetocentric latitude, east-positive longitude (test metadata)',
    latitudeType: 'planetocentric',
    longitudeDirection: 'east',
    valueUnit: 'm',
    provider: 'NASA PDS (test metadata)',
    version: 'test fixture',
    sourceUrl: 'https://example.org/mola-test',
    verticalDatum: 'Mars reference radius (test fixture)',
    timeStart: '1999-01-01',
    timeEnd: '2001-01-01',
    radiusM: Terrain.RADII.Mars,
    manifest: {
      schema: 'paradigm-shift.mola-megdr-crop.v1',
      dataSemantics: 'Median observed topography; count-zero bins masked.',
      measurementUncertainty: {
        status: 'not_provided',
        reason: 'Synthetic fixture: no per-bin vertical uncertainty estimate is available.'
      },
      sourceFiles: [{ name: 'MEGT.LBL', sha256: 'a'.repeat(64) }],
      countMask: { countProductId: 'MEGC-MARS-TEST', minimumObservationsPerBin: 1, validFraction: 0.8 },
      outputGrid: { sha256: 'b'.repeat(64) },
      limitations: ['Synthetic fixture: count-zero bins are masked.']
    }
  };
  const parsed = Terrain.parseAscGrid(ascii, meta);
  assert.equal(parsed.ok, true);
  const result = Terrain.analysePlanetSite(
    { id: 'mars-ref', name: 'Mars reference fixture', lat: 0, lon: 0, radiusKm: 0.3 },
    parsed.grid, meta, { minCoverage: 0.9, baselineM: 500, now: '2026-12-08' }
  );
  const observations = Terrain.observationsFor(result, '2026-12-08');
  const slope = observations.find((o) => o.feature === 'slope');
  assert.ok(slope);
  assert.equal(slope.body, 'Mars');
  assert.equal(slope.provenance.datasetId, 'MOLA-MEGDR-128');
  assert.equal(slope.location.coordinateSystem, meta.coordinateSystem);
  assert.equal(slope.time.start, '1999-01-01');
  assert.equal(slope.provenance.sourceManifestSchema, 'paradigm-shift.mola-megdr-crop.v1');
  assert.equal(slope.provenance.countMask.validFraction, 0.8);
  assert.equal(slope.provenance.measurementUncertainty.status, 'not_provided');
  assert.equal(slope.provenance.sourceFiles[0].sha256, 'a'.repeat(64));
  assert.equal(slope.provenance.outputGridChecksum, 'b'.repeat(64));
  assert.ok(slope.processingHistory.some((step) => step.step === 'quality-mask'));
  assert.ok(slope.limitations.includes('Synthetic fixture: count-zero bins are masked.'));
  assert.ok(slope.limitations.includes('Synthetic fixture: no per-bin vertical uncertainty estimate is available.'));
  assert.equal(slope.spatialResolution.unit, 'm');
  assert.ok(Math.abs(slope.spatialResolution.value - result.provenance.slopeBaselineM) < 0.01);
  assert.equal(Core.validateObservation(slope).valid, true);
});

test('planetary grids reject missing product radius and unconverted raw units', () => {
  const ascii = [
    'ncols 3', 'nrows 3', 'xllcorner -0.0015', 'yllcorner -0.0015',
    'cellsize 0.001', 'NODATA_value -9999', '1 2 3', '4 5 6', '7 8 9'
  ].join('\n');
  const parsed = Terrain.parseAscGrid(ascii);
  assert.equal(parsed.ok, true);
  const missingRadius = makePlanetMeta();
  delete missingRadius.radiusM;
  assert.throws(() => Terrain.planetGrid(parsed.grid, missingRadius), /product-specific body reference radius/);
  const rawDn = makePlanetMeta();
  rawDn.valueUnit = 'DN';
  assert.throws(() => Terrain.planetGrid(parsed.grid, rawDn), /already be converted to metres/);
  const wrongLatitude = makePlanetMeta();
  wrongLatitude.latitudeType = 'planetographic';
  assert.throws(() => Terrain.planetGrid(parsed.grid, wrongLatitude), /planetocentric latitude/);
});


test('NASADEM quality summary is recomputed from paired HGT and NUM bytes', () => {
  const summary = Terrain.summarizeNasademQuality(
    new Int16Array([100, -32768, 300, 400]),
    new Uint8Array([1, 1, 250, 0])
  );
  assert.equal(summary.ok, true);
  assert.deepEqual(summary.numClassCounts, { '0': 1, '1': 2, '250': 1 });
  assert.equal(summary.srtmSourceCellsNum1To23, 2);
  assert.equal(summary.srtmSourceCellsWithNonVoidElevation, 1);
  assert.equal(summary.srtmSourceVoidCells, 1);
  assert.equal(summary.nonSrtmOrOtherClassCells, 1);
  assert.equal(summary.srtmValidElevationFractionOfWholeTile, 0.25);
  assert.equal(summary.srtmValidElevationFractionWithinNum1To23, 0.5);
  assert.equal(Terrain.summarizeNasademQuality(new Int16Array([1]), new Uint8Array([1, 1])).ok, false);
});

test('NASADEM acquisition manifest validates dataset identity, NUM histogram, complete paired files and checksums', () => {
  const shaHgt = 'a'.repeat(64), shaNum = 'b'.repeat(64);
  const cells = 3601 * 3601;
  const manifest = {
    schema: 'paradigm-shift.nasadem-source-manifest',
    schemaVersion: '1.1.0',
    dataset: {
      shortName: 'NASADEM_HGT', version: '001',
      collectionConceptId: 'C2763264762-LPCLOUD',
      doi: '10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001',
      verticalReference: 'EGM96 geoid', elevationUnit: 'm',
      nativeGrid: '3601 x 3601 samples per 1-degree tile at 1 arc-second posting'
    },
    selection: {
      selectedCollectionConceptId: 'C2763264762-LPCLOUD',
      boundingBoxWgs84WestSouthEastNorth: [0, 0, 1, 1],
      cmrGranuleConceptIds: ['G123456-LPCLOUD'],
      cmrGranules: [{
        conceptId: 'G123456-LPCLOUD',
        collectionConceptId: 'C2763264762-LPCLOUD'
      }]
    },
    tiles: [{
      tile: 'n00e000',
      grid: { rows: 3601, columns: 3601 },
      sourceFiles: {
        hgt: { name: 'NASADEM_HGT_n00e000.hgt', bytes: cells * 2, sha256: shaHgt },
        num: { name: 'NASADEM_HGT_n00e000.num', bytes: cells, sha256: shaNum }
      },
      quality: {
        numClassCounts: { '1': cells - 2, '250': 1, '0': 1 },
        srtmSourceCellsNum1To23: cells - 2,
        srtmSourceCellsWithNonVoidElevation: cells - 3,
        srtmSourceVoidCells: 1,
        nonSrtmOrOtherClassCells: 1,
        srtmValidElevationFractionOfWholeTile: (cells - 3) / cells,
        srtmValidElevationFractionWithinNum1To23: (cells - 3) / (cells - 2)
      }
    }]
  };
  const sourceQuality = {
    ok: true,
    numClassCounts: { '1': cells - 2, '250': 1, '0': 1 },
    srtmSourceCellsNum1To23: cells - 2,
    srtmSourceCellsWithNonVoidElevation: cells - 3,
    srtmSourceVoidCells: 1,
    nonSrtmOrOtherClassCells: 1,
    srtmValidElevationFractionOfWholeTile: (cells - 3) / cells,
    srtmValidElevationFractionWithinNum1To23: (cells - 3) / (cells - 2)
  };
  const files = [
    { file: 'NASADEM_HGT_n00e000.hgt', bytes: cells * 2, sha256: shaHgt },
    { file: 'NASADEM_HGT_n00e000.num', bytes: cells, sha256: shaNum, sourceQuality }
  ];
  const valid = Terrain.validateNasademManifest(manifest, files);
  assert.equal(valid.ok, true, valid.reason || 'NASADEM manifest unexpectedly failed validation');
  assert.deepEqual(valid.verifiedTiles, ['n00e000']);
  assert.equal(Terrain.validateNasademManifest(manifest, files.slice(0, 1)).ok, false);
  const alteredBytesSummary = files.map((f) => f.file.endsWith('.num') ? { ...f, sourceQuality: { ...f.sourceQuality, numClassCounts: { '1': cells, '0': 1 } } } : f);
  assert.equal(Terrain.validateNasademManifest(manifest, alteredBytesSummary).ok, false);
  assert.equal(Terrain.validateNasademManifest(manifest, files.map((f, i) => i ? f : { ...f, sha256: 'c'.repeat(64) })).ok, false);
  const altered = structuredClone(manifest);
  altered.dataset.verticalReference = 'WGS84 ellipsoid';
  assert.equal(Terrain.validateNasademManifest(altered, files).ok, false);
  const inconsistent = structuredClone(manifest);
  inconsistent.tiles[0].quality.numClassCounts['1'] -= 1;
  assert.equal(Terrain.validateNasademManifest(inconsistent, files).ok, false);
  const wrongGranuleCollection = structuredClone(manifest);
  wrongGranuleCollection.selection.cmrGranules[0].collectionConceptId = 'C0000000000-LPCLOUD';
  assert.equal(Terrain.validateNasademManifest(wrongGranuleCollection, files).ok, false);
  const missingTile = structuredClone(manifest);
  missingTile.selection.boundingBoxWgs84WestSouthEastNorth = [0, 0, 2, 1];
  assert.equal(Terrain.validateNasademManifest(missingTile, files).ok, false);
  const wrongGranuleList = structuredClone(manifest);
  wrongGranuleList.selection.cmrGranuleConceptIds = ['G999999-LPCLOUD'];
  assert.equal(Terrain.validateNasademManifest(wrongGranuleList, files).ok, false);
});

