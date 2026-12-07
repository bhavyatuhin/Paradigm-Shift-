
/*!
 * analog-uncertainty.js (v1.0.0)
 * Representation of measurement uncertainty and propagation ONLY where the mathematics is justified.
 *
 * Principles:
 *   - Unknown uncertainty is reported as unknown. It is never 0 and never invented.
 *   - Only a STANDARD uncertainty (1 sigma-type) can be propagated. Other kinds are converted only when the extra
 *     information needed (coverage factor, distribution, sample count) is supplied; every conversion lists its assumptions.
 *   - Combination needs an explicit statement about correlation. "Unknown" gives an upper bound but ok:false.
 *   - Model uncertainty is a separate concept (see validateModelUncertainty) and is never mixed into measurement uncertainty.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AnalogUncertainty = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '1.0.0';

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isNil(v) { return v === null || v === undefined; }
  function issue(code, field, message) { return { code: code, field: field, message: message }; }

  /** Inverse standard-normal CDF (Acklam's rational approximation, relative error about 1e-9). */
  function normalQuantile(p) {
    if (!(p > 0 && p < 1)) throw new RangeError('p must be in (0, 1).');
    var a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    var b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
    var c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    var d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
    var pl = 0.02425, q, r;
    if (p < pl) { q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    if (p > 1 - pl) { q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    q = p - 0.5; r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  var TYPE_CLASSES = {
    standard_uncertainty: 'standard_uncertainty', standard_error: 'standard_error', standard_deviation: 'standard_deviation',
    expanded: 'expanded', expanded_uncertainty: 'expanded', half_range: 'half_range', ci_half_width: 'ci_half_width'
  };
  /** Map the free-text "type" to a known class, or 'unspecified' (cannot be used for propagation). */
  function classify(type) {
    return typeof type === 'string' && Object.prototype.hasOwnProperty.call(TYPE_CLASSES, type) ? TYPE_CLASSES[type] : 'unspecified';
  }

  /**
   * Check the NEW uncertainty fields (k, sampleCount, confidenceInterval, distribution).
   * The core checks value/type/unit. Returns { errors, warnings }.
   */
  function validate(u) {
    var errors = [], warnings = [];
    if (!isObj(u)) return { errors: errors, warnings: warnings };
    if (!isNil(u.k) && (!isNum(u.k) || u.k <= 0)) errors.push(issue('INVALID_UNCERTAINTY', 'uncertainty.k', 'Coverage factor k must be a number > 0.'));
    if (!isNil(u.sampleCount) && (!isNum(u.sampleCount) || u.sampleCount < 1 || Math.floor(u.sampleCount) !== u.sampleCount)) errors.push(issue('INVALID_UNCERTAINTY', 'uncertainty.sampleCount', 'sampleCount must be an integer >= 1.'));
    if (!isNil(u.confidenceInterval)) {
      var ci = u.confidenceInterval;
      if (!isObj(ci) || !isNum(ci.lower) || !isNum(ci.upper) || ci.lower > ci.upper) errors.push(issue('INVALID_UNCERTAINTY', 'uncertainty.confidenceInterval', 'confidenceInterval needs numeric lower <= upper.'));
      else if (!isNil(ci.level) && (!isNum(ci.level) || ci.level <= 0 || ci.level >= 1)) errors.push(issue('INVALID_UNCERTAINTY', 'uncertainty.confidenceInterval.level', 'level must be in (0, 1).'));
      else if (isNil(ci.level)) warnings.push(issue('CONFIDENCE_LEVEL_NOT_STATED', 'uncertainty.confidenceInterval.level', 'A confidence interval without a stated level cannot be converted to a standard uncertainty.'));
    }
    if (!isNil(u.distribution) && (!isObj(u.distribution) || ['normal', 'uniform', 'triangular', 'unknown'].indexOf(u.distribution.kind) === -1)) errors.push(issue('INVALID_UNCERTAINTY', 'uncertainty.distribution', 'distribution.kind must be normal, uniform, triangular or unknown.'));
    if (classify(u.type) === 'unspecified' && typeof u.type === 'string') warnings.push(issue('UNCERTAINTY_TYPE_UNSPECIFIED', 'uncertainty.type', 'Uncertainty type "' + u.type + '" is not a recognised kind; it is stored but cannot be propagated.'));
    return { errors: errors, warnings: warnings };
  }

  function validateModelUncertainty(m) {
    var errors = [], warnings = [];
    if (isNil(m)) return { errors: errors, warnings: warnings };
    if (!isObj(m) || typeof m.description !== 'string' || !m.description.trim() || typeof m.quantified !== 'boolean') errors.push(issue('INVALID_MODEL_UNCERTAINTY', 'modelUncertainty', 'modelUncertainty needs {description, quantified:boolean}.'));
    else if (m.quantified && !isNum(m.value)) errors.push(issue('INVALID_MODEL_UNCERTAINTY', 'modelUncertainty.value', 'quantified model uncertainty needs a numeric value.'));
    else if (!m.quantified && !isNil(m.value)) warnings.push(issue('MODEL_UNCERTAINTY_VALUE_IGNORED', 'modelUncertainty.value', 'A value was given although quantified is false.'));
    return { errors: errors, warnings: warnings };
  }

  /**
   * Convert a stored uncertainty to a STANDARD uncertainty, only when justified.
   * u: {value, type, k?, sampleCount?, distribution?, confidenceInterval?}; x: the measured value (needed for CI forms).
   * Returns { ok, value, assumptions[] } or { ok:false, reason }.
   */
  function toStandardUncertainty(u, x) {
    if (!isObj(u) || !isNum(u.value) || u.value < 0) return { ok: false, reason: 'No valid uncertainty value: uncertainty is unknown.' };
    var cls = classify(u.type);
    switch (cls) {
      case 'standard_uncertainty': return { ok: true, value: u.value, assumptions: ['Value is a standard uncertainty (1 sigma-type), as stated by the source.'] };
      case 'standard_error': return { ok: true, value: u.value, assumptions: ['Standard error of the reported estimate, used as its standard uncertainty.'] };
      case 'standard_deviation':
        if (isNum(u.sampleCount) && u.sampleCount >= 2) return { ok: true, value: u.value / Math.sqrt(u.sampleCount), assumptions: ['Value is the standard deviation of ' + u.sampleCount + ' repeated, independent measurements; the reported value is their mean; standard uncertainty of the mean = SD / sqrt(n).'] };
        return { ok: false, reason: 'A standard deviation describes scatter of samples, not the uncertainty of the reported value. Supply sampleCount (>= 2) to derive the uncertainty of a mean.' };
      case 'expanded':
        if (isNum(u.k) && u.k > 0) return { ok: true, value: u.value / u.k, assumptions: ['Expanded uncertainty divided by the stated coverage factor k = ' + u.k + '.'] };
        return { ok: false, reason: 'An expanded uncertainty needs its coverage factor k.' };
      case 'half_range': {
        var kind = u.distribution && u.distribution.kind;
        if (kind === 'uniform') return { ok: true, value: u.value / Math.sqrt(3), assumptions: ['Half-width of a rectangular (uniform) distribution: u = a / sqrt(3).'] };
        if (kind === 'triangular') return { ok: true, value: u.value / Math.sqrt(6), assumptions: ['Half-width of a triangular distribution: u = a / sqrt(6).'] };
        return { ok: false, reason: 'A half-range needs a stated distribution (uniform or triangular) to become a standard uncertainty.' };
      }
      case 'ci_half_width': {
        var ci = u.confidenceInterval;
        if (!(u.distribution && u.distribution.kind === 'normal') || !isObj(ci) || !isNum(ci.level)) return { ok: false, reason: 'A confidence-interval half-width needs a normal distribution and a stated confidence level.' };
        var z = normalQuantile(0.5 + ci.level / 2);
        return { ok: true, value: u.value / z, assumptions: ['Normal distribution; half-width of a ' + (ci.level * 100) + '% interval divided by z = ' + z.toFixed(6) + '.'] };
      }
      default:
        return { ok: false, reason: 'Uncertainty type "' + u.type + '" is unspecified; it cannot be interpreted as a standard uncertainty.' };
    }
  }

  /** Linear map y = factor * x + offset: u_y = |factor| * u_x (the offset does not matter). Only for a standard uncertainty. */
  function scaleLinear(standardU, factor) {
    if (!isNum(standardU) || standardU < 0 || !isNum(factor)) throw new TypeError('scaleLinear needs a standard uncertainty >= 0 and a numeric factor.');
    return Math.abs(factor) * standardU;
  }

  /**
   * Combine y = sum(c_i * x_i). terms: [{u, c}] with standard uncertainties u.
   * correlation: 'independent' -> root-sum-of-squares; 'full' (perfect positive correlation of the terms as weighted) -> sum of |c|u;
   * anything else -> { ok:false, upperBound } (never silently used).
   */
  function combine(terms, correlation) {
    if (!Array.isArray(terms) || terms.length === 0 || terms.some(function (t) { return !isObj(t) || !isNum(t.u) || t.u < 0 || !isNum(t.c); })) return { ok: false, reason: 'Every term needs a numeric coefficient c and a standard uncertainty u >= 0.' };
    var lin = terms.reduce(function (s, t) { return s + Math.abs(t.c) * t.u; }, 0);
    if (correlation === 'independent') return { ok: true, value: Math.sqrt(terms.reduce(function (s, t) { return s + Math.pow(t.c * t.u, 2); }, 0)), assumptions: ['Inputs are statistically independent; combined in quadrature.'] };
    if (correlation === 'full') return { ok: true, value: lin, assumptions: ['Inputs are perfectly correlated in the direction of the coefficients; absolute contributions add linearly.'] };
    return { ok: false, reason: 'Correlation between inputs was not stated ("independent" or "full" required). The value below is a conservative upper bound only.', upperBound: lin };
  }

  /** Mean of n independent measurements with standard uncertainties u_i: sqrt(sum u_i^2) / n. */
  function meanOfIndependent(us) {
    if (!Array.isArray(us) || us.length === 0 || us.some(function (v) { return !isNum(v) || v < 0; })) return { ok: false, reason: 'Needs a non-empty list of standard uncertainties >= 0.' };
    var n = us.length;
    return { ok: true, value: Math.sqrt(us.reduce(function (s, v) { return s + v * v; }, 0)) / n, assumptions: ['The ' + n + ' measurements of the same quantity are independent.'] };
  }

  /**
   * First-order (delta-method) propagation through a differentiable non-linear function: u_y = |f'(x)| * u_x.
   * Valid only when u_x is small relative to the curvature of f; the caller must supply the derivative.
   */
  function delta(derivativeAtX, standardU) {
    if (!isNum(derivativeAtX) || !isNum(standardU) || standardU < 0) throw new TypeError('delta needs a numeric derivative and a standard uncertainty >= 0.');
    return { ok: true, value: Math.abs(derivativeAtX) * standardU, assumptions: ['First-order (linearised) propagation; accurate only if the uncertainty is small compared with the curvature of the conversion.'] };
  }

  /**
   * Are two values statistically consistent? |a - b| <= k * sqrt(ua^2 + ub^2), assuming independent errors.
   * Returns { consistent: true|false|'unknown', ... }. 'unknown' when either uncertainty cannot be made standard.
   */
  function consistent(a, b, k) {
    k = k || 2;
    var sa = toStandardUncertainty(a.uncertainty, a.value), sb = toStandardUncertainty(b.uncertainty, b.value);
    if (!sa.ok || !sb.ok) return { consistent: 'unknown', reason: 'At least one standard uncertainty is unavailable: ' + (!sa.ok ? sa.reason : sb.reason) };
    var diff = Math.abs(a.value - b.value), lim = k * Math.sqrt(sa.value * sa.value + sb.value * sb.value);
    return { consistent: diff <= lim, difference: diff, limit: lim, k: k, assumptions: ['Errors are independent; criterion |a-b| <= k*sqrt(ua^2+ub^2).'].concat(sa.assumptions, sb.assumptions) };
  }

  /** Counts and spread of SUPPLIED uncertainties. Records without uncertainty are counted as unknown, never as zero. */
  function summarize(observations) {
    var out = { total: 0, known: 0, unknown: 0, explicitZero: 0, unspecifiedType: 0, byType: {}, byFeature: {},
      note: 'Records without uncertainty have UNKNOWN uncertainty, not zero.' };
    (observations || []).forEach(function (o) {
      if (!isObj(o)) return;
      out.total++;
      var u = o.uncertainty, f = out.byFeature[o.feature] || (out.byFeature[o.feature] = { known: 0, unknown: 0, min: null, max: null, unit: null });
      if (!isObj(u) || !isNum(u.value)) { out.unknown++; f.unknown++; return; }
      out.known++; f.known++;
      out.byType[u.type] = (out.byType[u.type] || 0) + 1;
      if (u.value === 0) out.explicitZero++;
      if (classify(u.type) === 'unspecified') out.unspecifiedType++;
      var unit = (o.measurement && o.measurement.unit) || null;
      if (f.unit === null) f.unit = unit;
      if (f.unit === unit) { f.min = f.min === null ? u.value : Math.min(f.min, u.value); f.max = f.max === null ? u.value : Math.max(f.max, u.value); }
    });
    return out;
  }

  return { VERSION: VERSION, normalQuantile: normalQuantile, classify: classify, validate: validate, validateModelUncertainty: validateModelUncertainty,
    toStandardUncertainty: toStandardUncertainty, scaleLinear: scaleLinear, combine: combine, meanOfIndependent: meanOfIndependent,
    delta: delta, consistent: consistent, summarize: summarize };
}));

