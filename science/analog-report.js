
/*!
 * analog-report.js (v0.1.0)
 * Builds a structured, reproducible report from an analog-matching-engine analysis, and CSV exports. No clock, no DOM, no network.
 * A report contains only what is in the analysis; nothing is added to make a result look stronger. PDF and charts are NOT implemented.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.AnalogReport = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function stable(v) { if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v); if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'; return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}'; }
  function csvCell(x) { var s = x === null || x === undefined ? '' : String(x); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function csv(rows) { return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n'; }

  function buildReport(analysis, options) {
    options = options || {};
    if (!analysis || !analysis.ok) throw new Error('buildReport needs a successful analysis.');
    var ids = options.candidateIds || analysis.results.map(function (r) { return r.candidateId; });
    var cands = analysis.results.filter(function (r) { return ids.indexOf(r.candidateId) !== -1; });
    var datasets = {}, units = {}, qc = [];
    cands.forEach(function (c) {
      c.provenance.forEach(function (p) { datasets[(p.datasetId || 'unspecified') + '|' + (p.sourceUrl || '')] = { datasetId: p.datasetId, sourceUrl: p.sourceUrl, dataStatus: p.dataStatus, synthetic: p.synthetic }; });
      c.features.forEach(function (f) { if (f.observation && f.observation.conversion) units[f.feature + ':' + f.observation.original.unit + '->' + f.observation.unit] = f.observation.conversion; });
      c.invalidObservations.forEach(function (o) { qc.push({ candidateId: c.candidateId, observationId: o.id, feature: o.feature, codes: o.codes }); });
    });
    var report = {
      reportId: 'rpt-' + String(analysis.inputFingerprint).replace(/^[a-z0-9]+:/, '').slice(0, 12),
      generatedAt: options.generatedAt || null,
      software: { engine: analysis.engine, note: 'versions of the modules that produced this analysis' },
      researchQuestion: analysis.profile.researchQuestion, profile: { id: analysis.profile.id, version: analysis.profile.version, status: analysis.profile.status, title: analysis.profile.title, body: analysis.profile.body },
      datasetInventory: Object.keys(datasets).sort().map(function (k) { return datasets[k]; }),
      methods: { comparison: 'Per-feature closeness = max(0, 1 - distance/tolerance) (triangular kernel), distance measured to a target value, interval or one-sided limit in canonical units.', aggregation: 'Weighted mean of closeness over SCORED features only; weights are profile weights.', terrainDistributions: 'When supplied, slope and Riley TRI Wasserstein-1 distances are preserved as independent physical diagnostics. They are not converted to similarity, are not weighted, and do not affect evidence coverage or ranking.', missingData: 'Missing, invalid, incompatible, conflicting, stale or non-evidence features are not scored and are never zero.', separation: 'Similarity, evidence coverage, data quality, terrain distribution diagnostics and mission suitability are reported separately.' },
      unitsAndNormalization: Object.keys(units).sort().map(function (k) { return { key: k, conversion: units[k] }; }),
      eligibility: { constraints: analysis.configuration.minimumEvidence, hardConstraintsByCandidate: cands.map(function (c) { return { candidateId: c.candidateId, suitability: c.missionSuitability.status, constraints: c.missionSuitability.constraints }; }) },
      configuration: analysis.configuration, inputFingerprint: analysis.inputFingerprint, ranking: analysis.ranking || [], scenarioRanking: analysis.scenarioRanking || [],
      candidates: cands.map(function (c) { return { candidateId: c.candidateId, name: c.name, status: c.status, rank: c.rank || null, similarity: c.similarity, evidenceCoverage: c.evidenceCoverage, dataQuality: c.dataQuality, missionSuitability: { status: c.missionSuitability.status }, features: c.features, terrainDistributionEvidence: c.terrainDistributionEvidence || null, provenance: c.provenance, explanation: c.explanation, whyThisMatchMightBeWrong: c.whyMightBeWrong }; }),
      qualityControl: qc,
      limitations: analysis.notes.concat(['No candidate in this report is a confirmed discovery or a validated analog.']),
      reproducibility: { statement: 'Re-running the engine with the same profile, options and observations reproduces this result exactly. The fingerprint hashes those inputs.', fingerprint: analysis.inputFingerprint, options: analysis.configuration.options },
      conclusions: { statement: 'Closeness scores are screening signals under stated, mostly illustrative, assumptions. They are not probabilities and have not been validated.', unresolvedQuestions: ['Are the profile targets, tolerances and weights appropriate for the real research question?', 'Do the data resolutions represent the actual sites?', 'Which missing features would change the ranking?'] },
      notImplemented: ['PDF export', 'charts', 'spatial coverage maps']
    };
    return report;
  }
  function toJSON(report) { return stable(report); }
  function featureRowsCSV(analysis) {
    var rows = [['candidateId', 'status', 'feature', 'role', 'state', 'weight', 'observedCanonical', 'unit', 'originalValue', 'originalUnit', 'target', 'targetUnit', 'tolerance', 'closeness', 'closenessLow', 'closenessHigh', 'contributionPoints', 'observationId', 'datasetId', 'dataStatus', 'flags', 'reason']];
    analysis.results.forEach(function (c) { c.features.forEach(function (f) { var o = f.observation || {}, cm = f.comparison || {}, ci = f.closenessInterval || {};
      rows.push([c.candidateId, c.status, f.feature, f.role, f.state, f.weight, cm.observedCanonical !== undefined ? cm.observedCanonical : o.value, o.unit, o.original && o.original.value, o.original && o.original.unit, cm.target !== undefined ? JSON.stringify(cm.target) : '', cm.targetUnit, cm.tolerance ? cm.tolerance.value : '', f.closeness, ci.low, ci.high, f.contribution ? f.contribution.points : '', o.id, o.datasetId, o.dataStatus, (f.flags || []).join(';'), f.reason || '']); }); });
    return csv(rows);
  }
  function terrainDistributionRowsCSV(analysis) {
    var rows = [['candidateId', 'metric', 'state', 'unit', 'wasserstein1', 'medianDifference', 'sampleCountCandidate', 'sampleCountReference', 'bodyCandidate', 'bodyReference', 'datasetCandidate', 'datasetReference', 'footprintRadiusM', 'support', 'reason', 'interpretation']];
    (analysis.results || []).forEach(function (c) {
      var evidence = c.terrainDistributionEvidence || {};
      ['slope', 'ruggedness'].forEach(function (metric) {
        var d = evidence[metric];
        if (!d) return;
        var counts = d.sampleCounts || [], bodies = d.bodies || [], datasets = d.sourceDatasets || [];
        rows.push([c.candidateId, metric, d.state || (d.ok ? 'comparable_distribution_distance' : 'not_comparable'),
          d.unit, d.wasserstein1, d.medianDifference, counts[0], counts[1], bodies[0], bodies[1],
          datasets[0], datasets[1], d.footprintRadiusM, d.support ? JSON.stringify(d.support) : '',
          d.reason || '', d.interpretation || d.method || '']);
      });
    });
    return csv(rows);
  }
  function rankingCSV(analysis) {
    var rows = [['rank', 'candidateId', 'name', 'status', 'similarity', 'evidenceCoverageWeighted', 'dataQuality', 'missionSuitability']];
    analysis.ranking.forEach(function (r) { var c = analysis.results.filter(function (x) { return x.candidateId === r.candidateId; })[0]; rows.push([r.rank, r.candidateId, r.name, r.status, r.similarity, c.evidenceCoverage.weighted, c.dataQuality.level, c.missionSuitability.status]); });
    analysis.results.filter(function (c) { return !c.rank; }).forEach(function (c) { rows.push(['', c.candidateId, c.name, c.status, '', c.evidenceCoverage.weighted, c.dataQuality.level, c.missionSuitability.status]); });
    return csv(rows);
  }
  return { VERSION: '0.1.0', buildReport: buildReport, toJSON: toJSON, featureRowsCSV: featureRowsCSV, terrainDistributionRowsCSV: terrainDistributionRowsCSV, rankingCSV: rankingCSV, _csv: csv };
}));

