
/*!
 * analog-temporal.js (v1.0.0)
 * Observation times, time ranges, aggregation metadata, stale-data checks, coverage and gap reporting.
 * Deterministic: nothing reads the system clock. Functions that need "now" take it as an argument.
 *
 * NOT implemented: computing local solar time, Mars solar longitude (Ls) or seasons from dates, because that needs an
 * ephemeris/orbital model. Those values are used only when the data source supplies them (time.localSolarTime, time.season).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AnalogTemporal = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '1.0.0';
  var AGGREGATION_METHODS = ['instant', 'mean', 'median', 'min', 'max', 'sum', 'other'];
  var DAY_MS = 86400000;

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isNil(v) { return v === null || v === undefined; }
  function issue(code, field, message) { return { code: code, field: field, message: message }; }

  function isValidIso(s) {
    if (typeof s !== 'string') return false;
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(s);
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12) return false;
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
    if (m[4] !== undefined && (+m[4] > 23 || +m[5] > 59 || (m[6] !== undefined && +m[6] > 59))) return false;
    return true;
  }
  /** ISO string -> milliseconds (UTC). A datetime without a zone is interpreted as UTC. Returns NaN for invalid input. */
  function toMs(s) {
    if (!isValidIso(s)) return NaN;
    var hasTime = s.indexOf('T') !== -1, hasTz = /(Z|[+-]\d{2}:\d{2})$/.test(s);
    return Date.parse(hasTime && !hasTz ? s + 'Z' : s);
  }

  /**
   * Check the NEW time fields (acquired, processed, localSolarTime, season, aggregation). start/end ordering is checked by
   * the core. Returns { errors, warnings }.
   */
  function validateExtras(time) {
    var errors = [], warnings = [];
    if (!isObj(time)) return { errors: errors, warnings: warnings };
    ['acquired', 'processed'].forEach(function (k) { if (!isNil(time[k]) && !isValidIso(time[k])) errors.push(issue('INVALID_TIME', 'time.' + k, 'time.' + k + ' is not a valid ISO 8601 date/datetime.')); });
    if (!isNil(time.localSolarTime) && (!isNum(time.localSolarTime) || time.localSolarTime < 0 || time.localSolarTime > 24)) errors.push(issue('INVALID_TIME', 'time.localSolarTime', 'localSolarTime must be a number in [0, 24] hours.'));
    if (!isNil(time.season)) {
      if (!isObj(time.season) || typeof time.season.system !== 'string' || !time.season.system || isNil(time.season.value)) errors.push(issue('INVALID_TIME', 'time.season', 'season must be {system, value} (e.g. {system:"Ls", value: 90}).'));
      else if (time.season.system === 'Ls' && (!isNum(time.season.value) || time.season.value < 0 || time.season.value >= 360)) errors.push(issue('INVALID_TIME', 'time.season.value', 'An Ls season value must be a number in [0, 360).'));
    }
    if (!isNil(time.aggregation)) {
      var a = time.aggregation;
      if (!isObj(a) || AGGREGATION_METHODS.indexOf(a.method) === -1) errors.push(issue('INVALID_TIME', 'time.aggregation.method', 'aggregation.method must be one of ' + AGGREGATION_METHODS.join(', ') + '.'));
      else if (!isNil(a.sampleCount) && (!isNum(a.sampleCount) || a.sampleCount < 1 || Math.floor(a.sampleCount) !== a.sampleCount)) errors.push(issue('INVALID_TIME', 'time.aggregation.sampleCount', 'sampleCount must be an integer >= 1.'));
      else if (a.method !== 'instant' && isNil(a.period) && !isNil(time.start) && !isNil(time.end)) warnings.push(issue('AGGREGATION_PERIOD_NOT_STATED', 'time.aggregation.period', 'Aggregation method given without a stated period.'));
    }
    return { errors: errors, warnings: warnings };
  }

  /** Time interval of an observation: {startMs, endMs, kind}. kind is 'range', 'instant' or 'unknown'. */
  function interval(obs) {
    var t = isObj(obs) ? obs.time : null;
    if (!isObj(t)) return { startMs: null, endMs: null, kind: 'unknown' };
    var s = isNil(t.start) ? NaN : toMs(t.start), e = isNil(t.end) ? NaN : toMs(t.end), acq = isNil(t.acquired) ? NaN : toMs(t.acquired);
    if (!isNaN(s) && !isNaN(e)) return { startMs: s, endMs: e, kind: s === e ? 'instant' : 'range' };
    if (!isNaN(s)) return { startMs: s, endMs: s, kind: 'instant', note: 'only start supplied' };
    if (!isNaN(e)) return { startMs: e, endMs: e, kind: 'instant', note: 'only end supplied' };
    if (!isNaN(acq)) return { startMs: acq, endMs: acq, kind: 'instant', note: 'acquisition time only' };
    return { startMs: null, endMs: null, kind: 'unknown' };
  }

  /** true / false, or null when either interval is unknown. */
  function overlaps(a, b) {
    var x = interval(a), y = interval(b);
    if (x.kind === 'unknown' || y.kind === 'unknown') return null;
    return x.startMs <= y.endMs && y.startMs <= x.endMs;
  }

  function ageDays(obs, now) {
    var n = toMs(now);
    if (isNaN(n)) throw new TypeError('ageDays needs "now" as a valid ISO 8601 string (the module never reads the clock).');
    var iv = interval(obs);
    return iv.kind === 'unknown' ? null : Math.max(0, (n - iv.endMs) / DAY_MS);
  }

  /** { status: 'fresh' | 'stale' | 'unknown_date', ageDays }. */
  function staleCheck(obs, options) {
    options = options || {};
    var age = ageDays(obs, options.now);
    if (age === null) return { status: 'unknown_date', ageDays: null };
    if (!isNum(options.maxAgeDays)) throw new TypeError('staleCheck needs options.maxAgeDays.');
    return { status: age > options.maxAgeDays ? 'stale' : 'fresh', ageDays: age, maxAgeDays: options.maxAgeDays };
  }

  /**
   * Which parts of a window are covered by observation intervals, and which are not.
   * Instants cover a single moment (zero length), so coveredFraction reflects genuine ranges only; nothing is interpolated.
   * Returns { window, covered[], gaps[], coveredFraction, instants, unknownTime, outsideWindow }.
   */
  function coverageOfWindow(observations, window) {
    var ws = toMs(window && window.start), we = toMs(window && window.end);
    if (isNaN(ws) || isNaN(we) || we <= ws) throw new RangeError('window needs valid ISO start < end.');
    var ivs = [], instants = 0, unknown = 0, outside = 0;
    (observations || []).forEach(function (o) {
      var iv = interval(o);
      if (iv.kind === 'unknown') { unknown++; return; }
      if (iv.endMs < ws || iv.startMs > we) { outside++; return; }
      if (iv.kind === 'instant') { instants++; return; }
      ivs.push([Math.max(iv.startMs, ws), Math.min(iv.endMs, we)]);
    });
    ivs.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    ivs.forEach(function (iv) { var last = merged[merged.length - 1]; if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]); else merged.push([iv[0], iv[1]]); });
    var gaps = [], cur = ws;
    merged.forEach(function (iv) { if (iv[0] > cur) gaps.push([cur, iv[0]]); cur = Math.max(cur, iv[1]); });
    if (cur < we) gaps.push([cur, we]);
    var coveredMs = merged.reduce(function (s, iv) { return s + (iv[1] - iv[0]); }, 0);
    function iso(p) { return { start: new Date(p[0]).toISOString(), end: new Date(p[1]).toISOString() }; }
    return { window: { start: window.start, end: window.end }, covered: merged.map(iso), gaps: gaps.map(iso), coveredFraction: coveredMs / (we - ws),
      instants: instants, unknownTime: unknown, outsideWindow: outside,
      note: 'Ranges only. Instant observations are counted separately and are not stretched over time.' };
  }

  /** Calendar-month coverage (Earth dates). Counts every month an observation interval touches. Hemisphere/season meaning is NOT applied. */
  function monthCoverage(observations) {
    var counts = []; for (var i = 0; i < 12; i++) counts.push(0);
    var unknown = 0;
    (observations || []).forEach(function (o) {
      var iv = interval(o);
      if (iv.kind === 'unknown') { unknown++; return; }
      var d = new Date(iv.startMs), end = new Date(iv.endMs), guard = 0, seen = {};
      var y = d.getUTCFullYear(), m = d.getUTCMonth();
      while ((y < end.getUTCFullYear() || (y === end.getUTCFullYear() && m <= end.getUTCMonth())) && guard++ < 1200) { seen[m] = true; m++; if (m === 12) { m = 0; y++; } }
      Object.keys(seen).forEach(function (k) { counts[+k]++; });
    });
    return { months: counts, unknownTime: unknown, note: 'Number of observations touching each calendar month (index 0 = January). Calendar months are not seasons.' };
  }

  /** Diurnal coverage from SOURCE-SUPPLIED local solar time only. Observations without it are counted as unknown. */
  function diurnalCoverage(observations, binHours) {
    binHours = binHours === undefined ? 4 : binHours;
    if (!isNum(binHours) || Math.floor(binHours) !== binHours || binHours < 1 || binHours > 24 || 24 % binHours !== 0) {
      throw new RangeError('binHours must be a positive integer divisor of 24.');
    }
    var bins = [], unknown = 0, invalid = 0, n = 24 / binHours;
    for (var i = 0; i < n; i++) bins.push({ from: i * binHours, to: (i + 1) * binHours, count: 0 });
    (observations || []).forEach(function (o) {
      var t = o && o.time && o.time.localSolarTime;
      if (!isNum(t)) { unknown++; return; }
      if (t < 0 || t >= 24) { invalid++; return; }
      bins[Math.floor(t / binHours)].count++;
    });
    return { bins: bins, unknownLocalTime: unknown, invalidLocalTime: invalid,
      note: 'Uses source-supplied local solar time in [0, 24); out-of-range values are excluded and counted as invalid. Local solar time is not computed here.' };
  }

  /** Seasonal coverage from SOURCE-SUPPLIED season values of one system (default solar longitude Ls, in degrees). */
  function seasonCoverage(observations, options) {
    options = options || {};
    var system = options.system || 'Ls', binDeg = options.binDeg === undefined ? 30 : options.binDeg;
    if (!isNum(binDeg) || Math.floor(binDeg) !== binDeg || binDeg < 1 || binDeg > 360 || 360 % binDeg !== 0) {
      throw new RangeError('binDeg must be a positive integer divisor of 360.');
    }
    var n = 360 / binDeg, bins = [], unknown = 0, otherSystem = 0, invalid = 0;
    for (var i = 0; i < n; i++) bins.push({ from: i * binDeg, to: (i + 1) * binDeg, count: 0 });
    (observations || []).forEach(function (o) {
      var s = o && o.time && o.time.season;
      if (!isObj(s)) { unknown++; return; }
      if (s.system !== system) { otherSystem++; return; }
      if (!isNum(s.value) || s.value < 0 || s.value >= 360) { invalid++; return; }
      bins[Math.floor(s.value / binDeg)].count++;
    });
    return { system: system, bins: bins, unknownSeason: unknown, otherSystem: otherSystem, invalidSeason: invalid,
      note: 'Uses source-supplied season angle in [0, 360); out-of-range values are excluded and counted as invalid. Seasons are not computed from dates.' };
  }

  function aggregationSummary(observations) {
    var out = { byMethod: {}, notStated: 0 };
    (observations || []).forEach(function (o) {
      var a = o && o.time && o.time.aggregation;
      if (!isObj(a)) { out.notStated++; return; }
      out.byMethod[a.method] = (out.byMethod[a.method] || 0) + 1;
    });
    return out;
  }

  /** Overall time span of the observations that have a known time. */
  function span(observations) {
    var s = null, e = null, unknown = 0;
    (observations || []).forEach(function (o) {
      var iv = interval(o);
      if (iv.kind === 'unknown') { unknown++; return; }
      s = s === null ? iv.startMs : Math.min(s, iv.startMs); e = e === null ? iv.endMs : Math.max(e, iv.endMs);
    });
    return { start: s === null ? null : new Date(s).toISOString(), end: e === null ? null : new Date(e).toISOString(), unknownTime: unknown };
  }

  return { VERSION: VERSION, AGGREGATION_METHODS: AGGREGATION_METHODS, isValidIso: isValidIso, toMs: toMs, validateExtras: validateExtras, interval: interval,
    overlaps: overlaps, ageDays: ageDays, staleCheck: staleCheck, coverageOfWindow: coverageOfWindow, monthCoverage: monthCoverage,
    diurnalCoverage: diurnalCoverage, seasonCoverage: seasonCoverage, aggregationSummary: aggregationSummary, span: span };
}));

