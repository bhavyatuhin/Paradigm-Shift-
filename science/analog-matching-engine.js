
/*!
 * analog-matching-engine.js (v0.1.0)
 * Deterministic, explainable matching of candidate observations against a MISSION PROFILE.
 * Pure functions: no DOM, no network, no clock, no randomness. Same inputs + same options => identical output.
 *
 * Built on the existing modules (and refusing to go beyond them):
 *   analog-data-core.js (v0.1.0)   observation validation + unit normalization   [required]
 *   analog-uncertainty.js          standard uncertainty + interval handling      [optional; without it intervals are null]
 *   analog-temporal.js             stale-data checks (needs options.now)         [optional]
 *   analog-provenance.js           stable SHA-256 fingerprints                   [optional; without it a non-cryptographic FNV-1a is used]
 *
 * FOUR CONCEPTS, NEVER MERGED (each is its own object in every result):
 *   similarity         how close the comparable, usable measurements are to the profile targets (weighted mean of 0..1 closeness)
 *   evidenceCoverage   how much of the profile's weighted requirement is supported by usable data
 *   dataQuality        what is known about the inputs (evidence class, uncertainty, time, resolution, flags). Categorical, not a probability
 *   missionSuitability whether documented hard constraints are satisfied / violated / not assessable
 *
 * MISSING-DATA POLICY (fixed, reported, never silent): a missing, invalid, incompatible, conflicting, stale or non-evidence feature is
 * NOT scored. It is not zero and not a "poor match". The similarity is a mean over scored features only, and it is returned ONLY if
 * the profile's minimum-evidence rules are met; otherwise status is "insufficient_evidence" and similarity is null.
 *
 * NO HIDDEN PENALTIES: flags (coarse resolution, unknown uncertainty, unknown time, illustrative target...) are reported, not subtracted.
 * A similarity score is a closeness measure under illustrative or researcher-supplied settings. It is not a probability, and it is not validation.
 */
(function (root, factory) {
  var deps = {};
  if (typeof module === 'object' && module.exports) {
    deps.Core = require('./analog-data-core.js');
    try { deps.Unc = require('./analog-uncertainty.js'); } catch (e) { deps.Unc = null; }
    try { deps.Temp = require('./analog-temporal.js'); } catch (e) { deps.Temp = null; }
    try { deps.Prov = require('./analog-provenance.js'); } catch (e) { deps.Prov = null; }
    module.exports = factory(deps);
  } else {
    deps.Core = root.AnalogDataCore; deps.Unc = root.AnalogUncertainty || null; deps.Temp = root.AnalogTemporal || null; deps.Prov = root.AnalogProvenance || null;
    root.AnalogMatching = factory(deps);
  }
}(typeof self !== 'undefined' ? self : this, function (deps) {
  'use strict';
  var Core = deps.Core, Unc = deps.Unc, Temp = deps.Temp, Prov = deps.Prov;
  if (!Core) throw new Error('analog-matching-engine.js needs analog-data-core.js to be loaded first.');
  var VERSION = '0.1.0', RESULT_SCHEMA = '1.0';
  var REAL_STATUSES = ['observed', 'derived', 'reported'];           // evidence classes that count as real evidence
  var NON_EVIDENCE = ['simulated', 'illustrative', 'unknown'];
  var TRUSTED_TARGET_STATUSES = ['reported', 'researcher_supplied', 'verified'];
  var STATUS_RANK = { observed: 0, derived: 1, reported: 2, simulated: 3, illustrative: 4, unknown: 5 };

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function r6(x) { return isNum(x) ? Math.round(x * 1e6) / 1e6 : x; }
  var TERRAIN_FEATURES = ['elevation', 'elevation_mean', 'elevation_range', 'slope', 'slope_variability', 'terrain_ruggedness_index'];
  function hasSha256Files(files) {
    return Array.isArray(files) && files.length > 0 && files.every(function (f) {
      return f && typeof f.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(f.sha256);
    });
  }
  function hasVerifiedTerrainSourceQuality(observation) {
    var p = observation && observation.provenance || {}, r = p.resampling;
    if (!r || r.method !== 'area-weighted mean of source elevation cells by rectangular overlap in a local tangent plane' ||
        !isNum(r.minSourceCoverage) || r.minSourceCoverage <= 0 || r.minSourceCoverage > 1 || !hasSha256Files(p.sourceFiles)) return false;
    if (observation.body === 'Earth') return p.numLayerLoaded === true && r.qualityPolicy === 'NASADEM_NUM_SRTM_1_23_ONLY';
    if (observation.body === 'Mars' || observation.body === 'Moon') {
      var mask = p.countMask;
      return r.qualityPolicy === 'product_native_quality_mask' && !!mask &&
        isNum(mask.validFraction) && mask.validFraction > 0 &&
        isNum(mask.minimumObservationsPerBin) && mask.minimumObservationsPerBin > 0;
    }
    return false;
  }

  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  /* ---------------------------------------------------------------- fingerprint (reproducibility, not security) */
  function stable(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}';
  }
  function fingerprint(v) {
    if (Prov && Prov.hashOf) return 'sha256:' + Prov.hashOf(v);
    var s = stable(v), h = 0x811c9dc5; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
    return 'fnv1a32:' + ('00000000' + h.toString(16)).slice(-8);
  }

  /* ---------------------------------------------------------------- profile validation */
  var ROLES = ['required', 'optional', 'informational'];
  var METHODS = ['target_value', 'target_interval', 'min', 'max'];
  function validateProfile(p) {
    var errors = [], warnings = [], i;
    function e(code, msg) { errors.push({ code: code, message: msg }); }
    function w(code, msg) { warnings.push({ code: code, message: msg }); }
    if (!isObj(p)) return { valid: false, errors: [{ code: 'PROFILE_NOT_OBJECT', message: 'Profile must be an object.' }], warnings: warnings };
    ['profileId', 'version', 'title', 'body', 'status'].forEach(function (k) { if (typeof p[k] !== 'string' || !p[k]) e('PROFILE_FIELD_MISSING', 'profile.' + k + ' is required.'); });
    if (!Array.isArray(p.features) || !p.features.length) e('PROFILE_NO_FEATURES', 'A profile needs at least one feature.');
    var seen = {};
    (p.features || []).forEach(function (f, n) {
      var at = 'features[' + n + ']';
      if (!isObj(f) || typeof f.feature !== 'string') { e('FEATURE_INVALID', at + ' needs a feature name.'); return; }
      if (seen[f.feature]) e('FEATURE_DUPLICATE', f.feature + ' appears twice.'); seen[f.feature] = true;
      if (ROLES.indexOf(f.role) === -1) e('FEATURE_ROLE', at + ' role must be one of ' + ROLES.join(', ') + '.');
      if (!Core.FEATURE_DEFS[f.feature]) { w('FEATURE_UNDEFINED_IN_CORE', f.feature + ' is not defined in analog-data-core FEATURE_DEFS; it can never be compared and will always count as unavailable.'); return; }
      if (f.role === 'informational') return;
      var c = f.comparison;
      if (!isObj(c) || METHODS.indexOf(c.method) === -1) { e('COMPARISON_METHOD', f.feature + ': comparison.method must be one of ' + METHODS.join(', ') + '.'); return; }
      if (typeof c.unit !== 'string' || !Core.convertValue(f.feature, 0, c.unit).ok) e('COMPARISON_UNIT', f.feature + ': unit "' + c.unit + '" is not convertible to the canonical unit by the core.');
      if (c.method === 'target_interval' ? !(Array.isArray(c.interval) && c.interval.length === 2 && isNum(c.interval[0]) && isNum(c.interval[1]) && c.interval[0] <= c.interval[1]) : !isNum(c.target)) e('COMPARISON_TARGET', f.feature + ': the target (or interval) is missing or not numeric. Targets are never invented: leave the feature informational if there is none.');
      if (!isObj(c.tolerance) || !isNum(c.tolerance.value) || c.tolerance.value <= 0) e('COMPARISON_TOLERANCE', f.feature + ': a positive tolerance {value, basis} is required to turn a distance into a closeness.');
      else if (c.tolerance.basis === 'illustrative') w('TOLERANCE_ILLUSTRATIVE', f.feature + ': tolerance is an illustrative design choice and must be validated by a researcher.');
      if (!isNum(f.weight) || f.weight <= 0) e('FEATURE_WEIGHT', f.feature + ': weight must be a number > 0 (with weightRationale).');
      else if (typeof f.weightRationale !== 'string' || !f.weightRationale) w('WEIGHT_RATIONALE_MISSING', f.feature + ': no weight rationale given.');
      if (['illustrative', 'undefined'].indexOf(f.targetStatus) !== -1) w('TARGET_NOT_VERIFIED', f.feature + ': target status is "' + f.targetStatus + '"; results will be preliminary.');
    });
    var req = (p.features || []).filter(function (f) { return f.role === 'required'; });
    if (!req.length) w('NO_REQUIRED_FEATURES', 'No required features: a candidate could be ranked on optional features alone.');
    if (!isObj(p.minimumEvidence)) e('MIN_EVIDENCE', 'profile.minimumEvidence {minWeightedCoverage, minScoredFeatures} is required.');
    for (i = 0; i < (p.hardConstraints || []).length; i++) {
      var h = p.hardConstraints[i];
      if (!isObj(h) || typeof h.id !== 'string' || typeof h.feature !== 'string' || ['<=', '>=', 'between'].indexOf(h.op) === -1) e('CONSTRAINT_INVALID', 'hardConstraints[' + i + '] needs id, feature, op (<=, >=, between), value/range and unit.');
      else if (['illustrative', 'undefined'].indexOf(h.status) !== -1) w('CONSTRAINT_NOT_VERIFIED', h.id + ': constraint status is "' + h.status + '".');
    }
    if (p.status === 'illustrative_template') w('PROFILE_IS_TEMPLATE', 'This profile is an illustrative template, not a verified representation of any mission.');
    return { valid: errors.length === 0, errors: errors, warnings: warnings };
  }

  /* ---------------------------------------------------------------- comparison kernels */
  function distance(c, v) {   // v and the numbers in c are in the SAME (canonical) unit
    if (c.method === 'target_value') return Math.abs(v - c.target);
    if (c.method === 'target_interval') return Math.max(c.interval[0] - v, v - c.interval[1], 0);
    if (c.method === 'min') return Math.max(c.target - v, 0);
    return Math.max(v - c.target, 0);   // max
  }
  function closeness(d, tol) { return Math.max(0, 1 - d / tol); }          // triangular kernel: 1 at/inside target, 0 at tolerance
  /* closeness over [v - k*u, v + k*u]: exact min/max of the monotone-in-distance kernel */
  function closenessInterval(c, v, u, tol, k) {
    var lo = v - k * u, hi = v + k * u, dm, dM;
    if (c.method === 'target_value') { dm = (c.target >= lo && c.target <= hi) ? 0 : Math.min(Math.abs(lo - c.target), Math.abs(hi - c.target)); dM = Math.max(Math.abs(lo - c.target), Math.abs(hi - c.target)); }
    else if (c.method === 'target_interval') { var a = c.interval[0], b = c.interval[1]; dm = (hi >= a && lo <= b) ? 0 : Math.min(Math.abs(hi - a), Math.abs(lo - b)); dM = Math.max(distance(c, lo), distance(c, hi)); }
    else { dm = Math.min(distance(c, lo), distance(c, hi)); dM = Math.max(distance(c, lo), distance(c, hi)); }
    return { low: closeness(dM, tol), high: closeness(dm, tol) };
  }
  function toCanonical(feature, value, unit) { var r = Core.convertValue(feature, value, unit); return r.ok ? r : null; }
  function toleranceCanonical(f) {   // tolerance is a DIFFERENCE: linear factor only, never the offset
    var r = Core.convertValue(f.feature, 0, f.comparison.unit), t = f.comparison.tolerance.value;
    return r.ok && r.linear !== false ? t * r.factor : null;
  }
  function targetsCanonical(f) {
    var c = f.comparison, out = { method: c.method };
    function conv(x) { var r = Core.convertValue(f.feature, x, c.unit); return r.ok ? r.value : null; }
    if (c.method === 'target_interval') { out.interval = [conv(c.interval[0]), conv(c.interval[1])]; if (out.interval.indexOf(null) !== -1) return null; }
    else { out.target = conv(c.target); if (out.target === null) return null; }
    return out;
  }

  /* ---------------------------------------------------------------- observations -> per-candidate evidence */
  function gate(raw) {   // run the CORE validator; the engine never accepts what the core rejects
    var r = Core.normalizeObservation(raw);
    var v = r.validation || {};
    if (r.ok && v.valid) return { state: 'usable', obs: r.observation, warnings: v.warnings || [] };
    var codes = (v.errors || []).map(function (e) { return e.code; });
    if (v.status === 'incomplete' || codes.indexOf('MISSING_VALUE') !== -1) return { state: 'missing', id: raw && raw.id, feature: raw && raw.feature, reason: raw && raw.measurement && raw.measurement.missingReason || 'value not supplied', codes: codes };
    return { state: 'invalid', id: raw && raw.id, feature: raw && raw.feature, codes: codes, messages: (v.errors || []).map(function (e) { return e.message; }) };
  }
  function pick(list) {   // deterministic preference among several usable observations of one feature
    return list.slice().sort(function (a, b) {
      var s = (STATUS_RANK[a.dataStatus] || 9) - (STATUS_RANK[b.dataStatus] || 9); if (s) return s;
      var ra = a.spatialResolution && isNum(a.spatialResolution.value) ? a.spatialResolution.value : Infinity, rb = b.spatialResolution && isNum(b.spatialResolution.value) ? b.spatialResolution.value : Infinity;
      if (a.spatialResolution && b.spatialResolution && a.spatialResolution.unit === b.spatialResolution.unit && ra !== rb) return ra - rb;
      return cmp(a.id, b.id);
    })[0];
  }
  /*
   * Numerical disagreement is tested ONLY for records with explicitly aligned support.
   * No temporal aggregation, reprojection, resampling or footprint equivalence is inferred.
   */
  function supportSignature(o) {
    var loc = o.location || {}, time = o.time || {}, res = o.spatialResolution || {};
    var method = o.measurement && o.measurement.method;
    if (!o.body || !isNum(loc.latitude) || !isNum(loc.longitude) || !loc.coordinateSystem ||
        !time.start || !time.end || !isNum(res.value) || !res.value || !res.unit ||
        !method || typeof method !== 'string') return null;
    var resolution = res.value;
    if (res.unit === 'km') resolution *= 1000;
    var axes = res.axisValues ? (res.unit === 'deg'
      ? { latitude: res.axisValues.latitude, longitude: res.axisValues.longitude, unit: 'deg' }
      : { x: res.axisValues.x * (res.unit === 'km' ? 1000 : 1), y: res.axisValues.y * (res.unit === 'km' ? 1000 : 1), unit: 'm' })
      : { x: r6(resolution), y: r6(resolution), unit: res.unit === 'deg' ? 'deg' : 'm' };
    return stable({
      body: o.body,
      location: { latitude: loc.latitude, longitude: loc.longitude, coordinateSystem: loc.coordinateSystem,
        latitudeType: loc.latitudeType || null, longitudeDirection: loc.longitudeDirection || null },
      time: { start: time.start, end: time.end },
      spatialResolution: axes,
      verticalDatum: o.provenance && o.provenance.verticalDatum || null,
      method: method.trim().toLowerCase()
    });
  }
  function supportRelation(list) {
    if (list.length < 2) return { state: 'aligned', groups: 1 };
    var signatures = list.map(supportSignature);
    if (signatures.some(function (s) { return s === null; })) return { state: 'support_unknown', groups: null };
    var unique = {};
    signatures.forEach(function (s) { unique[s] = true; });
    var count = Object.keys(unique).length;
    return { state: count === 1 ? 'aligned' : 'incomparable', groups: count };
  }
  function conflictOf(list, chosen) {
    if (list.length < 2) return { conflict: false, among: [] };
    var relation = supportRelation(list);
    var among = list.map(function (o) { return o.id; }).sort();
    if (relation.state !== 'aligned') return { conflict: relation.state, among: among, supportGroups: relation.groups };
    var others = list.filter(function (o) { return o !== chosen; });
    var res = others.map(function (o) {
      if (!Unc) return 'unknown';
      var c = Unc.consistent({ value: chosen.measurement.value, uncertainty: chosen.uncertainty }, { value: o.measurement.value, uncertainty: o.uncertainty }, 2);
      return c.consistent === 'unknown' ? 'unknown' : (c.consistent ? 'false' : 'true');
    });
    return { conflict: res.indexOf('true') !== -1 ? true : (res.indexOf('unknown') !== -1 ? 'consistency_unknown' : 'replicates_consistent'), among: among };
  }

  /* ---------------------------------------------------------------- hard constraints */
  function evalConstraint(h, usableByFeature, opts) {
    var list = usableByFeature[h.feature] || [];
    var out = { id: h.id, feature: h.feature, op: h.op, status: 'not_assessable', constraintStatus: h.status || 'undefined', rationale: h.rationale || null };
    if (!list.length) { out.reason = 'No usable observation of ' + h.feature + '. A constraint that cannot be assessed is reported as such, not as passed.'; return out; }
    var chosen = pick(list), cf = conflictOf(list, chosen);
    if (TERRAIN_FEATURES.indexOf(h.feature) !== -1 && !hasVerifiedTerrainSourceQuality(chosen)) {
      out.reason = 'Terrain hard constraint requires a checksum-verified DEM, common metric-grid area aggregation, and a valid NASADEM NUM or planetary observation-count mask. This observation does not meet that source-quality contract.';
      out.observationIds = [chosen.id];
      return out;
    }
    if (cf.conflict === true) {
      out.reason = 'Multiple observations of ' + h.feature + ' conflict beyond their stated uncertainties. The constraint is not assessed against a selected value.';
      out.conflictingObservationIds = cf.among;
      return out;
    }
    if (cf.conflict === 'incomparable' || cf.conflict === 'support_unknown' || cf.conflict === 'consistency_unknown' || cf.conflict === 'replicates_consistent') {
      out.reason = cf.conflict === 'incomparable'
        ? 'Multiple observations of ' + h.feature + ' have different temporal or spatial support / measurement definitions. They are not aggregated or selected; the constraint is not assessed.'
        : cf.conflict === 'support_unknown'
          ? 'Multiple observations of ' + h.feature + ' lack complete support metadata, so comparability cannot be established. The constraint is not assessed.'
          : cf.conflict === 'replicates_consistent'
            ? 'Multiple aligned observations of ' + h.feature + ' are mutually consistent, but no declared aggregation model or covariance information is available. The constraint is not assessed against an arbitrarily selected record.'
            : 'Multiple aligned observations of ' + h.feature + ' cannot be checked for consistency because uncertainty is unavailable. The constraint is not assessed.';
      out.observationIds = cf.among;
      return out;
    }
    if (!opts.allowSynthetic && (NON_EVIDENCE.indexOf(chosen.dataStatus) !== -1 || chosen.synthetic === true)) {
      out.reason = 'Only non-evidence data (' + chosen.dataStatus + (chosen.synthetic === true ? ', synthetic flag' : '') + ') are available for ' + h.feature + '; not used to enforce a constraint.';
      return out;
    }
    var ct = function (x) { var r = Core.convertValue(h.feature, x, h.unit); return r.ok ? r.value : null; };
    var v = chosen.measurement.value, lim, lo = v, hi = v, uncertainty = null;
    if (Unc && chosen.uncertainty) {
      var su = Unc.toStandardUncertainty(chosen.uncertainty, v);
      if (su.ok) {
        var k = opts.intervalK;
        uncertainty = { standard: r6(su.value), k: k, basis: 'measurement estimate +/- k times standard uncertainty; sensitivity interval, not a probability.' };
        lo = v - k * su.value;
        hi = v + k * su.value;
      } else uncertainty = { standard: null, reason: su.reason };
    } else uncertainty = { standard: null, reason: 'No uncertainty supplied.' };
    if (!uncertainty || uncertainty.standard === null) {
      out.reason = 'Measurement uncertainty cannot be expressed as a standard uncertainty; the hard constraint is not assessed rather than treating unknown uncertainty as zero.';
      out.observed = { value: r6(v), interval: null, unit: chosen.measurement.unit, observationId: chosen.id, dataStatus: chosen.dataStatus, synthetic: chosen.synthetic === true };
      out.uncertainty = uncertainty;
      return out;
    }
    if (h.op === 'between') {
      var a = ct(h.range[0]), b = ct(h.range[1]);
      if (a === null || b === null || a > b) { out.reason = 'Constraint range is invalid or its unit is not convertible.'; return out; }
      lim = [a, b];
      if (lo >= a && hi <= b) out.status = 'satisfied';
      else if (hi < a || lo > b) out.status = 'violated';
      else { out.reason = 'The measurement uncertainty interval crosses a constraint boundary; neither satisfaction nor violation is established.'; }
    } else {
      lim = ct(h.value);
      if (lim === null) { out.reason = 'Constraint unit not convertible.'; return out; }
      if (h.op === '<=') {
        if (hi <= lim) out.status = 'satisfied';
        else if (lo > lim) out.status = 'violated';
        else out.reason = 'The measurement uncertainty interval crosses the upper constraint; neither satisfaction nor violation is established.';
      } else {
        if (lo >= lim) out.status = 'satisfied';
        else if (hi < lim) out.status = 'violated';
        else out.reason = 'The measurement uncertainty interval crosses the lower constraint; neither satisfaction nor violation is established.';
      }
    }
    out.observed = { value: r6(v), interval: uncertainty && uncertainty.standard !== null ? [r6(lo), r6(hi)] : null,
      unit: chosen.measurement.unit, observationId: chosen.id, dataStatus: chosen.dataStatus, synthetic: chosen.synthetic === true };
    out.uncertainty = uncertainty;
    out.limit = lim;
    if (out.status === 'satisfied') out.reason = 'The full measurement uncertainty interval is within the documented constraint.';
    else if (out.status === 'violated') out.reason = 'The full measurement uncertainty interval is outside the documented constraint.';
    return out;
  }
  /* ---------------------------------------------------------------- evaluate one candidate */
  function evaluateCandidate(profile, cand, opts) {
    var gated = (cand.observations || []).map(gate), usable = {}, missing = [], invalid = [];
    gated.forEach(function (g) {
      if (g.state === 'usable') (usable[g.obs.feature] = usable[g.obs.feature] || []).push(g.obs);
      else if (g.state === 'missing') missing.push(g); else invalid.push(g);
    });
    var features = [], wTotal = 0, wScored = 0, sumWS = 0, sumLow = 0, sumHigh = 0, allIntervals = true, reqTotal = 0, reqScored = 0, scoredCount = 0, syntheticUsed = false, nonEvidenceBlocked = 0, untrustedTarget = false;
    profile.features.forEach(function (f) {
      var rec = { feature: f.feature, role: f.role, state: null, weight: f.weight || null, whyItMatters: f.whyItMatters || null, caveat: f.caveat || null, targetStatus: f.targetStatus || null, flags: [] };
      var def = Core.FEATURE_DEFS[f.feature], list = usable[f.feature] || [];
      var weighted = f.role !== 'informational';
      if (weighted) { wTotal += f.weight; if (f.role === 'required') reqTotal++; }
      if (!def) { rec.state = 'undefined_feature'; rec.reason = (f.unavailableReason ? f.unavailableReason + ' ' : '') + '(' + f.feature + ' is not defined in the data core, so no compatible measurement can exist.)'; features.push(rec); return; }
      if (f.unavailableReason) { rec.state = 'unavailable'; rec.reason = f.unavailableReason; features.push(rec); return; }
      if (!list.length) {
        var m = missing.filter(function (x) { return x.feature === f.feature; }), iv = invalid.filter(function (x) { return x.feature === f.feature; });
        rec.state = iv.length && !m.length ? 'invalid' : 'missing';
        rec.reason = iv.length ? 'Observation(s) rejected by the data core: ' + iv.map(function (x) { return x.codes.join('/'); }).join('; ') : m.length ? 'Value not supplied (' + m[0].reason + '). Missing is not zero.' : 'No observation of this feature for this candidate.';
        rec.rejected = iv.map(function (x) { return { id: x.id, codes: x.codes }; }); features.push(rec); return;
      }
      // definition compatibility (e.g. a project-defined index must not be compared with a standardized one)
      if (f.methodMustMatch) {
        var re = new RegExp(f.methodMustMatch, 'i');
        var okm = list.filter(function (o) { return re.test(o.measurement.method || ''); });
        if (!okm.length) { rec.state = 'incompatible_definition'; rec.reason = 'Measurement method does not match the required definition /' + f.methodMustMatch + '/ (found: ' + list.map(function (o) { return '"' + (o.measurement.method || 'unstated') + '"'; }).join(', ') + '). Not compared.'; features.push(rec); return; }
        list = okm;
      }
      var chosen = pick(list), cf = conflictOf(list, chosen);
      rec.observation = { id: chosen.id, dataStatus: chosen.dataStatus, synthetic: chosen.synthetic === true, datasetId: chosen.provenance && chosen.provenance.datasetId || null, sourceUrl: chosen.provenance && chosen.provenance.sourceUrl || null,
        original: chosen.measurement.original || { value: chosen.measurement.value, unit: chosen.measurement.unit }, value: r6(chosen.measurement.value), unit: chosen.measurement.unit, conversion: chosen.measurement.conversion || null };
      if (list.length > 1) rec.alternatives = list.filter(function (o) { return o !== chosen; }).map(function (o) { return o.id; }).sort();
      if (cf.conflict === true) { rec.state = 'conflict'; rec.reason = 'Observations disagree beyond their stated uncertainties (' + cf.among.join(', ') + '). They are not averaged; the feature is unresolved and not scored.'; features.push(rec); return; }
      if (cf.conflict === 'incomparable' || cf.conflict === 'support_unknown' ||
          cf.conflict === 'replicates_consistent' || cf.conflict === 'consistency_unknown') {
        rec.state = 'incomparable_observations';
        rec.reason = cf.conflict === 'incomparable'
          ? 'Observations have different time periods, spatial support or measurement definitions. No aggregation or arbitrary selection is performed.'
          : cf.conflict === 'support_unknown'
            ? 'Multiple observations lack the metadata needed to establish common support. No aggregation or arbitrary selection is performed.'
            : cf.conflict === 'consistency_unknown'
              ? 'Observations share declared support, but their consistency cannot be checked because one or more uncertainty estimates are missing or unusable. No record is selected or scored.'
              : 'Observations share declared support and are mutually consistent, but no aggregation model or covariance information is supplied. No record is selected or scored.';
        delete rec.observation;
        delete rec.alternatives;
        rec.observationIds = cf.among;
        rec.supportGroups = cf.supportGroups === undefined ? null : cf.supportGroups;
        rec.flags.push(cf.conflict === 'incomparable' ? 'observation_support_differs'
          : cf.conflict === 'support_unknown' ? 'observation_support_unknown'
            : cf.conflict === 'consistency_unknown' ? 'observation_consistency_unknown'
              : 'replicate_aggregation_required');
        features.push(rec);
        return;
      }
      if (f.requiresTimePeriod && !(chosen.time && chosen.time.start && chosen.time.end)) {
        rec.state = 'time_support_unknown';
        rec.reason = 'This feature requires an explicit start and end date. A climatology or period-unknown value cannot be treated as a comparable time-period measurement.';
        rec.flags.push('required_time_period_unknown');
        delete rec.observation;
        features.push(rec);
        return;
      }
      if (!chosen.provenance || !chosen.provenance.datasetId) rec.flags.push('dataset_identity_unknown');
      if (!chosen.provenance || !(chosen.provenance.sourceUrl || chosen.provenance.doi)) rec.flags.push('source_reference_unknown');
      if (Temp && f.maxAgeDays && opts.now) { var sc = Temp.staleCheck(chosen, { now: opts.now, maxAgeDays: f.maxAgeDays }); rec.age = sc; if (sc.status === 'stale') { rec.state = 'stale'; rec.reason = 'Observation is ' + Math.round(sc.ageDays) + ' days old (limit ' + f.maxAgeDays + ').'; features.push(rec); return; } if (sc.status === 'unknown_date') rec.flags.push('observation_time_unknown'); }
      else if (!(chosen.time && (chosen.time.start || chosen.time.end || chosen.time.acquired))) rec.flags.push('observation_time_unknown');
      var nonEv = NON_EVIDENCE.indexOf(chosen.dataStatus) !== -1 || chosen.synthetic === true;
      if (nonEv && !opts.allowSynthetic) { rec.state = 'non_evidence_blocked'; rec.reason = 'Only ' + chosen.dataStatus + (chosen.synthetic ? ' (synthetic)' : '') + ' data are available. They are not used as evidence unless the analysis is explicitly run with allowSynthetic.'; nonEvidenceBlocked++; features.push(rec); return; }
      if (f.role === 'informational') { rec.state = 'informational'; rec.reason = 'Reported for context; the profile defines no target, so it is not scored.'; features.push(rec); return; }
      if (TERRAIN_FEATURES.indexOf(f.feature) !== -1 && !hasVerifiedTerrainSourceQuality(chosen)) {
        rec.state = 'source_quality_unknown';
        rec.reason = 'Terrain evidence requires checksum-verified source files, common metric-grid area aggregation, and a valid NASADEM NUM or planetary observation-count mask. Native-grid or unmasked terrain summaries are not eligible for scoring.';
        rec.flags.push('terrain_source_quality_unverified');
        features.push(rec);
        return;
      }
      var tg = targetsCanonical(f), tol = toleranceCanonical(f);
      if (!tg || tol === null) { rec.state = 'incompatible_target'; rec.reason = 'Profile target/tolerance cannot be expressed in the core canonical unit for ' + f.feature + '.'; features.push(rec); return; }
      var v = chosen.measurement.value, d = distance(tg, v), s = closeness(d, tol);
      rec.state = 'scored'; rec.comparison = { method: f.comparison.method, target: f.comparison.target !== undefined ? f.comparison.target : f.comparison.interval, targetUnit: f.comparison.unit, targetCanonical: tg.target !== undefined ? r6(tg.target) : tg.interval.map(r6), tolerance: f.comparison.tolerance, toleranceCanonical: r6(tol), kernel: 'triangular: closeness = max(0, 1 - distance/tolerance)', distanceCanonical: r6(d), observedCanonical: r6(v), canonicalUnit: chosen.measurement.unit };
      rec.closeness = r6(s); rec.contribution = null;   // filled once the weight total is known
      var su = Unc && chosen.uncertainty ? Unc.toStandardUncertainty(chosen.uncertainty, v) : { ok: false, reason: 'No uncertainty supplied.' };
      rec.uncertainty = su.ok ? { standard: r6(su.value), unit: chosen.measurement.unit, assumptions: su.assumptions } : { standard: null, reason: su.reason };
      if (su.ok) { var iv2 = closenessInterval(tg, v, su.value, tol, opts.intervalK); rec.closenessInterval = { low: r6(iv2.low), high: r6(iv2.high), k: opts.intervalK, basis: 'closeness evaluated over value +/- k*u (u = standard uncertainty). A sensitivity interval, NOT a probability.' }; sumLow += f.weight * iv2.low; sumHigh += f.weight * iv2.high; }
      else { allIntervals = false; rec.flags.push('uncertainty_unknown'); }
      if (f.maxSpatialResolution && chosen.spatialResolution && chosen.spatialResolution.unit === f.maxSpatialResolution.unit && chosen.spatialResolution.value > f.maxSpatialResolution.value) rec.flags.push('coarser_than_profile_requirement');
      if (!chosen.spatialResolution) rec.flags.push('spatial_resolution_unknown');
      if (nonEv) { syntheticUsed = true; rec.flags.push('non_evidence_data_used'); }
      if (TRUSTED_TARGET_STATUSES.indexOf(f.targetStatus) === -1) { untrustedTarget = true; rec.flags.push('target_not_verified'); }
      if (f.comparison.tolerance.basis === 'illustrative') rec.flags.push('tolerance_illustrative');
      wScored += f.weight; sumWS += f.weight * s; scoredCount++; if (f.role === 'required') reqScored++;
      features.push(rec);
    });
    features.forEach(function (r) { if (r.state === 'scored') { r.contribution = { weight: r.weight, weightFraction: r6(r.weight / wScored), points: r6(r.weight * r.closeness / wScored), formula: 'weight/sum(weights of scored features) * closeness' }; } });

    /* constraints */
    var cons = (profile.hardConstraints || []).map(function (h) { return evalConstraint(h, usable, opts); });
    var overrides = (opts.constraintOverrides || []).filter(function (o) { return o.candidateId === cand.id; });
    cons.forEach(function (c) { var o = overrides.filter(function (x) { return x.constraintId === c.id; })[0]; if (o && c.status === 'violated') { c.overridden = { reason: o.reason || null, by: o.by || null }; } });
    var violated = cons.filter(function (c) { return c.status === 'violated' && !c.overridden; }), notAssess = cons.filter(function (c) { return c.status === 'not_assessable'; });

    var me = profile.minimumEvidence, wCov = wTotal ? wScored / wTotal : 0, reqCov = reqTotal ? reqScored / reqTotal : 1;
    var insufficient = [];
    if (scoredCount < (me.minScoredFeatures || 1)) insufficient.push('Only ' + scoredCount + ' feature(s) could be scored; the profile requires at least ' + (me.minScoredFeatures || 1) + '.');
    if (wCov < (me.minWeightedCoverage || 0)) insufficient.push('Weighted evidence coverage ' + r6(wCov) + ' is below the profile minimum ' + me.minWeightedCoverage + '.');
    if (me.requireAllRequired !== false && reqCov < 1) insufficient.push('Required feature(s) not scored: ' + features.filter(function (r) { return r.role === 'required' && r.state !== 'scored'; }).map(function (r) { return r.feature + ' (' + r.state + ')'; }).join(', ') + '.');
    if (nonEvidenceBlocked && !scoredCount) insufficient.push('Only synthetic or illustrative data are available for this candidate.');

    var status, sim = null, simInt = null;
    if (violated.length) status = 'excluded';
    else if (insufficient.length) status = 'insufficient_evidence';
    else {
      sim = r6(sumWS / wScored);
      var unverifiedProfile = profile.status !== 'verified';
      var unverifiedTolerance = features.some(function (r) {
        if (r.state !== 'scored') return false;
        var f = profile.features.filter(function (x) { return x.feature === r.feature; })[0];
        return !f || f.targetStatus !== 'verified' || !f.comparison ||
          !f.comparison.tolerance || f.comparison.tolerance.basis !== 'verified';
      });
      var incompleteEvidenceQuality = features.some(function (r) {
        if (r.state !== 'scored') return false;
        return r.flags.length > 0 || !r.observation || REAL_STATUSES.indexOf(r.observation.dataStatus) === -1 ||
          !r.observation.datasetId || !r.observation.sourceUrl;
      });
      status = (syntheticUsed || untrustedTarget || unverifiedProfile || unverifiedTolerance || incompleteEvidenceQuality) ? 'preliminary' : 'ranked';
      if (allIntervals && scoredCount) simInt = { low: r6(sumLow / wScored), high: r6(sumHigh / wScored), k: opts.intervalK, basis: 'weighted mean of per-feature closeness intervals; sensitivity to stated measurement uncertainty only. NOT a probability.' };
    }

    /* data quality: categorical, with its rule */
    var sc = features.filter(function (r) { return r.state === 'scored'; });
    var qFlags = {}; sc.forEach(function (r) { r.flags.forEach(function (f) { qFlags[f] = (qFlags[f] || 0) + 1; }); });
    var qlevel = !sc.length ? 'none' : (syntheticUsed ? 'illustrative' : (Object.keys(qFlags).length === 0 && sc.every(function (r) { return REAL_STATUSES.indexOf(r.observation.dataStatus) !== -1; }) ? 'adequate' : 'limited'));
    var res = { candidateId: cand.id, name: cand.name || cand.id, location: cand.location || null, status: status, illustrative: syntheticUsed,
      similarity: { value: sim, interval: simInt, scale: '0..1 weighted mean closeness', scoredFeatures: scoredCount, note: sim === null ? 'Not calculated: ' + (status === 'excluded' ? 'candidate excluded by a hard constraint.' : insufficient.join(' ')) : 'Closeness under this profile\'s targets, tolerances and weights. Not a probability of equivalence and not validated.' },
      evidenceCoverage: { weighted: r6(wCov), required: r6(reqCov), scored: scoredCount, total: profile.features.length, formula: 'sum(weights of scored features) / sum(weights of all weighted features in the profile)', missing: features.filter(function (r) { return r.state !== 'scored' && r.state !== 'informational'; }).map(function (r) { return { feature: r.feature, state: r.state, reason: r.reason }; }), sufficient: insufficient.length === 0, insufficientReasons: insufficient },
      dataQuality: { level: qlevel, rule: 'adequate = every scored feature is observed/derived/reported with known uncertainty, time and resolution and no flags; limited = any flag; illustrative = synthetic/illustrative data used; none = nothing scored', flagCounts: qFlags, counts: { usable: gated.filter(function (g) { return g.state === 'usable'; }).length, missing: missing.length, invalid: invalid.length } },
      missionSuitability: { status: violated.length ? 'fails_constraint' : (notAssess.length || !cons.length ? (cons.length ? 'constraints_not_fully_assessed' : 'no_constraints_defined') : 'meets_documented_constraints'), constraints: cons, note: 'Refers only to the profile\'s documented hard constraints. It is not a statement that the site is suitable for a mission.' },
      terrainDistributionEvidence: cand.terrainDistributionEvidence && isObj(cand.terrainDistributionEvidence) ? {
        role: 'independent_diagnostic_not_scored',
        slope: cand.terrainDistributionEvidence.slope ? clone(cand.terrainDistributionEvidence.slope) : null,
        ruggedness: cand.terrainDistributionEvidence.ruggedness ? clone(cand.terrainDistributionEvidence.ruggedness) : null,
        note: 'Physical distribution distances are independent diagnostics. They are not converted to closeness, do not contribute to weighted similarity, evidence coverage, or candidate ranking.'
      } : null,
      features: features, invalidObservations: invalid.map(function (x) { return { id: x.id, feature: x.feature, codes: x.codes, messages: x.messages }; }),
      provenance: sc.map(function (r) { return r.observation; }).concat(features.filter(function (r) { return r.state !== 'scored' && r.observation; }).map(function (r) { return r.observation; })).map(function (o) { return { observationId: o.id, datasetId: o.datasetId, sourceUrl: o.sourceUrl, dataStatus: o.dataStatus, synthetic: o.synthetic }; }) };
    res.whyMightBeWrong = whyWrong(profile, res, sc);
    res.explanation = explain(profile, res, sc, violated);
    return res;
  }

  function whyWrong(profile, res, sc) {
    var out = [];
    function add(sev, text) { out.push({ severity: sev, text: text }); }
    if (res.illustrative) add('major', 'Synthetic or illustrative data were used. The numbers demonstrate the method; they say nothing about any real place.');
    if (profile.status === 'illustrative_template') add('major', 'The mission profile is an illustrative template: targets, tolerances and weights are placeholders until a researcher validates them.');
    sc.forEach(function (r) {
      if (r.flags.indexOf('target_not_verified') !== -1) add('caution', r.feature + ': the target is "' + r.targetStatus + '", not a verified requirement.');
      if (r.flags.indexOf('uncertainty_unknown') !== -1) add('caution', r.feature + ': the measurement uncertainty is unknown (not zero), so the closeness has no interval.');
      if (r.flags.indexOf('coarser_than_profile_requirement') !== -1) add('caution', r.feature + ': the data resolution is coarser than the profile asks for, so a small site can differ from the area mean.');
      if (r.flags.indexOf('spatial_resolution_unknown') !== -1) add('info', r.feature + ': spatial resolution not stated; the area the value represents is unknown.');
      if (r.flags.indexOf('observation_time_unknown') !== -1) add('info', r.feature + ': observation time/period not stated, so representativeness over time is unknown.');
      if (r.caveat) add('info', r.feature + ': ' + r.caveat);
    });
    res.evidenceCoverage.missing.forEach(function (m) { add(m.state === 'conflict' ? 'major' : 'caution', m.feature + ' is ' + m.state.replace(/_/g, ' ') + ' (' + m.reason + '). It is not scored, so this result says nothing about it.'); });
    if (res.evidenceCoverage.weighted < 1 && res.status !== 'insufficient_evidence' && res.status !== 'excluded') add('caution', 'Only ' + Math.round(res.evidenceCoverage.weighted * 100) + '% of the profile weight is supported, so candidates with different coverage are not directly comparable.');
    (profile.caveats || []).forEach(function (c) { add('info', c); });
    add('info', 'Earth cannot reproduce every property of ' + profile.body + ' (for example gravity, atmosphere and radiation). A match on listed features is not an equivalence of environments.');
    return out;
  }
  function explain(profile, res, sc, violated) {
    var p = [];
    if (res.status === 'excluded') p.push(res.name + ' is excluded from ranking: ' + violated.map(function (c) { return c.id + ' (' + c.reason + ')'; }).join('; ') + '.');
    else if (res.status === 'insufficient_evidence') p.push(res.name + ' cannot be scored responsibly: ' + res.evidenceCoverage.insufficientReasons.join(' '));
    else {
      var best = sc.slice().sort(function (a, b) { return b.closeness - a.closeness || cmp(a.feature, b.feature); }), worst = sc.slice().sort(function (a, b) { return a.closeness - b.closeness || cmp(a.feature, b.feature); });
      p.push(res.name + ' scores ' + res.similarity.value + ' (closeness, 0 to 1) against "' + profile.title + '" from ' + sc.length + ' feature(s), covering ' + Math.round(res.evidenceCoverage.weighted * 100) + '% of the profile weight. Status: ' + res.status + '.');
      p.push('Strongest: ' + best.slice(0, 2).map(function (r) { return r.feature + ' (closeness ' + r.closeness + ')'; }).join(', ') + '. Weakest: ' + worst.slice(0, 2).map(function (r) { return r.feature + ' (closeness ' + r.closeness + ')'; }).join(', ') + '.');
    }
    p.push('Data quality: ' + res.dataQuality.level + '. Mission suitability: ' + res.missionSuitability.status.replace(/_/g, ' ') + '.');
    return p.join(' ');
  }

  /* ---------------------------------------------------------------- evaluate all candidates */
  function normalizeOptions(o) { o = o || {}; return { allowSynthetic: o.allowSynthetic === true, now: o.now || null, intervalK: isNum(o.intervalK) && o.intervalK > 0 ? o.intervalK : 2, constraintOverrides: Array.isArray(o.constraintOverrides) ? o.constraintOverrides : [] }; }
  function evaluate(input) {
    var profile = input.profile, opts = normalizeOptions(input.options), pv = validateProfile(profile);
    if (!pv.valid) return { ok: false, engine: { name: 'analog-matching-engine', version: VERSION, resultSchema: RESULT_SCHEMA }, errors: pv.errors, warnings: pv.warnings, results: [], ranking: [] };
    var cands = (input.candidates || []).slice().sort(function (a, b) { return cmp(String(a.id), String(b.id)); });
    var results = cands.map(function (c) { return evaluateCandidate(profile, c, opts); });
    var rankable = results.filter(function (r) { return r.status === 'ranked'; }).sort(function (a, b) { return (b.similarity.value - a.similarity.value) || cmp(a.candidateId, b.candidateId); });
    var scenarioRankable = results.filter(function (r) { return r.status === 'preliminary'; }).sort(function (a, b) { return (b.similarity.value - a.similarity.value) || cmp(a.candidateId, b.candidateId); });
    var ranking = rankable.map(function (r, i) { r.rank = i + 1; return { rank: i + 1, candidateId: r.candidateId, name: r.name, similarity: r.similarity.value, status: r.status }; });
    var scenarioRanking = scenarioRankable.map(function (r, i) { r.scenarioRank = i + 1; return { rank: i + 1, candidateId: r.candidateId, name: r.name, similarity: r.similarity.value, status: r.status, note: 'Scenario ordering only; profile targets and/or tolerances are not fully verified.' }; });
    var config = { profileId: profile.profileId, profileVersion: profile.version, weights: profile.features.filter(function (f) { return f.role !== 'informational'; }).map(function (f) { return { feature: f.feature, weight: f.weight, rationale: f.weightRationale || null }; }), minimumEvidence: profile.minimumEvidence, options: opts };
    var counts = {}; results.forEach(function (r) { counts[r.status] = (counts[r.status] || 0) + 1; });
    return { ok: true, engine: { name: 'analog-matching-engine', version: VERSION, resultSchema: RESULT_SCHEMA, dataCoreVersion: Core.VERSION },
      profile: { id: profile.profileId, version: profile.version, status: profile.status, title: profile.title, body: profile.body, researchQuestion: profile.researchQuestion || null, validation: { warnings: pv.warnings } },
      configuration: config, inputFingerprint: fingerprint({ profile: profile, options: opts, candidates: cands.map(function (c) { return { id: c.id, observations: c.observations, terrainDistributionEvidence: c.terrainDistributionEvidence || null }; }) }),
      results: results, ranking: ranking, scenarioRanking: scenarioRanking, summary: { candidates: results.length, counts: counts, ranked: ranking.length, scenarioRanked: scenarioRanking.length },
      notes: ['Scores are closeness values under the stated profile; they are not probabilities and not validated.', 'Missing, invalid, conflicting, stale and non-evidence features are never scored as zero.'].concat(pv.warnings.map(function (w) { return w.message; })) };
  }

  /* ---------------------------------------------------------------- sensitivity / counterfactuals */
  function variant(profile, fn) { var p = clone(profile); fn(p); return p; }
  function sensitivity(input, cfg) {
    cfg = cfg || {}; var wf = cfg.weightFactors || [0.5, 2], tf = cfg.toleranceFactors || [0.5, 2], profile = input.profile;
    var base = evaluate(input);
    if (!base.ok) return { available: false, reason: 'Baseline analysis failed: ' + base.errors.map(function (e) { return e.code; }).join(', ') };
    var scoredFeatures = {}; base.results.forEach(function (r) { r.features.forEach(function (f) { if (f.state === 'scored') scoredFeatures[f.feature] = true; }); });
    var names = Object.keys(scoredFeatures).sort();
    var baseOrder = base.ranking.length ? base.ranking : (base.scenarioRanking || []);
    var orderType = base.ranking.length ? 'verified_scientific_ranking' : 'preliminary_scenario_ordering';
    if (baseOrder.length < 2) return { available: false, reason: 'Fewer than two candidates have a comparable baseline ordering (verified or preliminary scenario).', orderType: orderType };
    if (names.length < 2) return { available: false, reason: 'Fewer than two features are scored, so weights and leave-one-out have nothing to vary.', orderType: orderType };
    var scenarios = [];
    function run(id, description, p, feature, kind) {
      var r = evaluate({ profile: p, candidates: input.candidates, options: input.options });
      var order = r.ranking.length ? r.ranking : (r.scenarioRanking || []);
      scenarios.push({ id: id, description: description, feature: feature || null, kind: kind, ranking: order.map(function (x) { return x.candidateId; }), topId: order.length ? order[0].candidateId : null,
        similarities: order.reduce(function (m, x) { m[x.candidateId] = x.similarity; return m; }, {}) });
    }
    names.forEach(function (n) {
      wf.forEach(function (f) { run('weight:' + n + 'x' + f, n + ' weight x' + f, variant(profile, function (p) { p.features.forEach(function (x) { if (x.feature === n) x.weight = x.weight * f; }); }), n, 'weight'); });
      tf.forEach(function (f) { run('tolerance:' + n + 'x' + f, n + ' tolerance x' + f, variant(profile, function (p) { p.features.forEach(function (x) { if (x.feature === n && x.comparison && x.comparison.tolerance) x.comparison.tolerance.value = x.comparison.tolerance.value * f; }); }), n, 'tolerance'); });
      if (cfg.leaveOneOut !== false) run('remove:' + n, 'remove ' + n + ' from the profile (minScoredFeatures lowered to the remaining weighted features so the test varies the ranking, not the evidence minimum)', variant(profile, function (p) { p.features = p.features.filter(function (x) { return x.feature !== n; }); var rem = p.features.filter(function (x) { return x.role !== 'informational'; }).length; p.minimumEvidence = Object.assign({}, p.minimumEvidence, { minScoredFeatures: Math.min(p.minimumEvidence.minScoredFeatures || 1, Math.max(rem, 1)) }); }), n, 'remove');
    });
    var baseRank = {}; baseOrder.forEach(function (r, i) { baseRank[r.candidateId] = i + 1; });
    var perCandidate = baseOrder.map(function (r, baseIndex) {
      var ranks = [baseIndex + 1], inN = 0; scenarios.forEach(function (s) { var i = s.ranking.indexOf(r.candidateId); if (i >= 0) { ranks.push(i + 1); inN++; } });
      return { candidateId: r.candidateId, baselineRank: baseIndex + 1, minRank: Math.min.apply(null, ranks), maxRank: Math.max.apply(null, ranks), rankedInScenarios: inN, scenarios: scenarios.length };
    });
    var influence = names.map(function (n) {
      var rel = scenarios.filter(function (s) { return s.feature === n; }), shift = 0, topChanges = 0;
      rel.forEach(function (s) { if (s.topId !== baseOrder[0].candidateId) topChanges++; baseOrder.forEach(function (r, baseIndex) { var i = s.ranking.indexOf(r.candidateId); shift = Math.max(shift, i < 0 ? baseOrder.length : Math.abs(i + 1 - (baseIndex + 1))); }); });
      return { feature: n, maxRankShift: shift, scenariosChangingTop: topChanges, scenarios: rel.length };
    }).sort(function (a, b) { return b.maxRankShift - a.maxRankShift || cmp(a.feature, b.feature); });
    var topUnstable = scenarios.filter(function (s) { return s.topId !== baseOrder[0].candidateId; }), reasons = [];
    if (topUnstable.length) reasons.push('The top-ranked candidate changes in ' + topUnstable.length + ' of ' + scenarios.length + ' scenarios (e.g. ' + topUnstable.slice(0, 3).map(function (s) { return s.description; }).join('; ') + ').');
    perCandidate.slice(0, 3).forEach(function (c) { if (c.maxRank - c.minRank > 1) reasons.push(c.candidateId + ' ranges from rank ' + c.minRank + ' to ' + c.maxRank + ' across scenarios.'); });
    return { available: true, baselineOrderType: orderType, baseline: baseOrder.map(function (r) { return r.candidateId; }), scenarios: scenarios, perCandidate: perCandidate, featureInfluence: influence,
      assessment: { stable: reasons.length === 0, reasons: reasons, rule: 'Heuristic: stable = the top candidate never changes and none of the top three moves by more than one rank across the scenarios. Not a statistical test.' },
      limitations: ['One-at-a-time perturbations of weights and tolerances only; no joint or probabilistic exploration.', 'Scenario ranges are conventional factors, not estimates of real parameter uncertainty.', 'Only features scored in the baseline are varied.'] };
  }

  /* ---------------------------------------------------------------- adapters */
  function candidatesFromObservations(observations, keyFn) {
    var key = keyFn || function (o) { return o.location.latitude.toFixed(4) + ',' + o.location.longitude.toFixed(4); }, m = {};
    observations.forEach(function (o) { var k = key(o); (m[k] = m[k] || { id: k, name: k, location: o.location, observations: [] }).observations.push(o); });
    return Object.keys(m).sort().map(function (k) { return m[k]; });
  }
  /* Convert the existing website's dossier features ({id,label,value,unit,quality,provenance,datasetId}) into core observations.
     MOCK provenance becomes simulated + synthetic, so the engine treats it as non-evidence unless allowSynthetic is set. */
  var APP_FEATURE = { tempMean: ['temperature_mean', { '°C': 'C', 'C': 'C' }], elevation: ['elevation', { m: 'm' }], slope: ['slope', { '°': 'deg', deg: 'deg' }], aridity: [null, null], ruggedness: [null, null] };
  function observationsFromAppDossier(cellId, lat, lon, features, datasetId) {
    var out = [];
    (features || []).forEach(function (f) {
      var map = APP_FEATURE[f.id]; if (!map || !map[0]) return;
      var unit = map[1][f.unit]; if (!unit) return;
      var mock = String(f.provenance).toUpperCase() === 'MOCK';
      out.push({ id: datasetId + '.' + cellId + '.' + map[0], body: 'Earth', synthetic: mock ? true : undefined, location: { latitude: lat, longitude: lon, coordinateSystem: 'app grid cell centre (frame not verified)' }, feature: map[0],
        measurement: { value: f.available === false ? null : f.value, unit: unit, method: 'app dossier value (' + f.provenance + ')', missingReason: f.available === false ? 'not available in the app dataset' : undefined },
        dataStatus: mock ? 'simulated' : 'observed', provenance: { sourceName: 'Paradigm Shift app dossier', datasetId: datasetId, sourceUrl: mock ? null : undefined },
        limitations: mock ? ['SYNTHETIC: prototype value generated by the app, not a measurement.'] : undefined });
    });
    return out;
  }

  return { VERSION: VERSION, RESULT_SCHEMA: RESULT_SCHEMA, REAL_STATUSES: REAL_STATUSES, NON_EVIDENCE: NON_EVIDENCE, validateProfile: validateProfile, evaluate: evaluate, sensitivity: sensitivity,
    candidatesFromObservations: candidatesFromObservations, observationsFromAppDossier: observationsFromAppDossier, fingerprint: fingerprint, _gate: gate };
}));

