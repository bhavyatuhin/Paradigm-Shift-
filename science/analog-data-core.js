
/*!
 * analog-data-core.js  (v0.1.0)
 * Standalone, dependency-free data-core for Paradigm Shift.
 *
 * Responsibilities (kept deliberately separate):
 *   1. Observation model + validation        -> validateObservation / validateCollection
 *   2. Unit normalization                    -> convertValue / normalizeObservation / ingest
 *   3. Dataset registry + provenance         -> createRegistry / validateDatasetDescriptor
 *   4. Adapter interface (future real data)  -> validateAdapter / runAdapter / createStaticAdapter
 *   5. Coverage + uncertainty reporting      -> summarizeObservations / coverageNear / groupByFeature
 *
 * NOT in this module: scoring, matching, ranking, rendering, network access.
 * Nothing here claims that any dataset is verified. See README-data-core.md.
 *
 * Works as a classic <script> (global `AnalogDataCore`) and as a CommonJS module.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AnalogDataCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '0.1.0';
  var SCHEMA_VERSION = '1.0';

  // ---------------------------------------------------------------- constants
  var BODIES = ['Earth', 'Moon', 'Mars'];
  var DATA_STATUSES = ['observed', 'derived', 'simulated', 'illustrative'];
  var TOP_LEVEL_FIELDS = ['id', 'body', 'synthetic', 'location', 'feature', 'measurement',
    'uncertainty', 'time', 'spatialResolution', 'provenance', 'quality', 'dataStatus',
    'processingHistory', 'limitations'];
  var ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-]{2,127}$/;
  var RESOLUTION_UNITS = ['m', 'km', 'deg'];

  // Mean radii in km, used ONLY by coverageNear(). Taken from general knowledge, NOT verified
  // against an official source in this project. Verify before relying on distances.
  var BODY_MEAN_RADIUS_KM = { Earth: 6371.0088, Moon: 1737.4, Mars: 3389.5 };

  /**
   * Feature definitions: canonical unit and the ONLY conversions this module will perform.
   * canonicalUnit === null means "unit is method-dependent; keep as supplied, never convert".
   * Anything not listed in `units` is rejected, never guessed.
   */
  var FEATURE_DEFS = {
    elevation: {
      description: 'Height relative to a stated datum',
      canonicalUnit: 'm',
      units: {
        m: { factor: 1, offset: 0, linear: true, rule: 'identity' },
        km: { factor: 1000, offset: 0, linear: true, rule: 'm = km * 1000' }
      },
      range: null,
      incompatibleUnits: {}
    },
    slope: {
      description: 'Terrain slope angle (scale-dependent: depends on the baseline it was computed over)',
      canonicalUnit: 'deg',
      units: {
        deg: { factor: 1, offset: 0, linear: true, rule: 'identity' },
        rad: { factor: 180 / Math.PI, offset: 0, linear: true, rule: 'deg = rad * 180/pi' },
        '%': {
          fn: function (v) { return Math.atan(v / 100) * 180 / Math.PI; },
          linear: false, rule: 'deg = atan(percent/100) * 180/pi (rise/run * 100)'
        }
      },
      range: [0, 90],
      incompatibleUnits: {}
    },
    ruggedness: {
      description: 'Terrain ruggedness (metric is method-dependent, e.g. TRI in metres or a dimensionless index)',
      canonicalUnit: null,
      units: {
        m: { rule: 'kept as supplied' },
        '1': { rule: 'kept as supplied (dimensionless)' }
      },
      range: [0, Infinity],
      incompatibleUnits: {}
    },
    temperature_mean: {
      description: 'Mean temperature over a stated period (surface vs air temperature must be stated in method)',
      canonicalUnit: 'K',
      units: {
        K: { factor: 1, offset: 0, linear: true, rule: 'identity' },
        C: { factor: 1, offset: 273.15, linear: true, rule: 'K = C + 273.15' },
        F: { factor: 5 / 9, offset: 459.67 * 5 / 9, linear: true, rule: 'K = (F + 459.67) * 5/9' }
      },
      range: [0, Infinity],
      incompatibleUnits: {}
    },
    aridity_index: {
      description: 'Dimensionless aridity index (definition is method-dependent; state it in method)',
      canonicalUnit: '1',
      units: { '1': { factor: 1, offset: 0, linear: true, rule: 'identity' } },
      range: [0, Infinity],
      incompatibleUnits: {}
    },
    ice_abundance: {
      description: 'Water-ice abundance expressed as a mass fraction',
      canonicalUnit: 'mass_fraction',
      units: {
        mass_fraction: { factor: 1, offset: 0, linear: true, rule: 'identity' },
        'wt%': { factor: 0.01, offset: 0, linear: true, rule: 'mass_fraction = wt% / 100' }
      },
      range: [0, 1],
      incompatibleUnits: {
        'vol%': 'Volume percent cannot be converted to mass fraction without a density assumption; refusing to guess.',
        vol_fraction: 'Volume fraction cannot be converted to mass fraction without a density assumption; refusing to guess.',
        'kg/m3': 'Mass concentration per volume cannot be converted to mass fraction without bulk density; refusing to guess.'
      }
    }
  };

  // ------------------------------------------------------------------ helpers
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isStr(v) { return typeof v === 'string' && v.trim().length > 0; }
  function isNil(v) { return v === null || v === undefined; }
  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

  function isHttpUrl(s) {
    if (typeof s !== 'string') return false;
    try { var u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; }
    catch (e) { return false; }
  }

  function isValidIso(s) {
    if (typeof s !== 'string') return false;
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(s);
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12) return false;
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
    if (m[4] !== undefined) {
      if (+m[4] > 23 || +m[5] > 59 || (m[6] !== undefined && +m[6] > 59)) return false;
    }
    return true;
  }

  function isoToMs(s) {
    var hasTime = s.indexOf('T') !== -1;
    var hasTz = /(Z|[+-]\d{2}:\d{2})$/.test(s);
    return Date.parse(hasTime && !hasTz ? s + 'Z' : s);
  }

  function makeIssue(code, field, message) { return { code: code, field: field, message: message }; }

  function finalize(r) {
    if (r.errors.length === 0) r.status = 'valid';
    else if (r.errors.every(function (e) { return e.code === 'MISSING_VALUE'; })) r.status = 'incomplete';
    else r.status = 'invalid';
    r.valid = r.status === 'valid';
    r.missingMeasurement = r.errors.some(function (e) { return e.code === 'MISSING_VALUE'; });
    return r;
  }

  // ---------------------------------------------------------- unit conversion
  /**
   * Convert a number for a feature from `unit` to the feature's canonical unit.
   * Returns {ok:true, value, unit, rule, linear, factor, offset} or {ok:false, code, message}.
   * Never guesses: unknown or incompatible units return ok:false.
   */
  function convertValue(feature, value, unit) {
    var def = FEATURE_DEFS[feature];
    if (!def) return { ok: false, code: 'UNKNOWN_FEATURE', message: 'Feature "' + feature + '" has no unit definition.' };
    if (!isNum(value)) return { ok: false, code: 'VALUE_NOT_NUMERIC', message: 'Value is not a finite number.' };
    var u = Object.prototype.hasOwnProperty.call(def.units, unit) ? def.units[unit] : null;
    if (!u) {
      if (def.incompatibleUnits && Object.prototype.hasOwnProperty.call(def.incompatibleUnits, unit)) {
        return { ok: false, code: 'UNSUPPORTED_CONVERSION', message: def.incompatibleUnits[unit] };
      }
      return {
        ok: false, code: 'UNKNOWN_UNIT',
        message: 'Unit "' + unit + '" is not defined for feature "' + feature + '". Supported: ' +
          Object.keys(def.units).join(', ') + '.'
      };
    }
    if (def.canonicalUnit === null || unit === def.canonicalUnit) {
      return { ok: true, value: value, unit: unit, rule: null, linear: true, factor: 1, offset: 0 };
    }
    var v = u.fn ? u.fn(value) : value * u.factor + u.offset;
    return { ok: true, value: v, unit: def.canonicalUnit, rule: u.rule, linear: !!u.linear,
      factor: u.factor === undefined ? null : u.factor, offset: u.offset || 0 };
  }

  /** Explicit helper: convert a 0..360 east longitude to -180..180. Never applied automatically. */
  function longitude360To180(lon) {
    if (!isNum(lon) || lon < 0 || lon > 360) throw new RangeError('Expected a longitude in [0, 360].');
    return lon > 180 ? lon - 360 : lon;
  }

  // -------------------------------------------------------------- validation
  /**
   * Validate one observation. Pure and deterministic.
   * options: { registry, allowUnknownFeatures }
   * Returns { id, status: 'valid'|'incomplete'|'invalid', valid, missingMeasurement, errors[], warnings[] }
   *  - invalid:    at least one error (structure, range, unit, provenance, ...)
   *  - incomplete: the ONLY problem is a missing measurement value (null/absent). A value of 0 is NOT missing.
   */
  function validateObservation(obs, options) {
    options = options || {};
    var r = { id: null, status: 'invalid', valid: false, missingMeasurement: false, errors: [], warnings: [] };
    function err(c, f, m) { r.errors.push(makeIssue(c, f, m)); }
    function warn(c, f, m) { r.warnings.push(makeIssue(c, f, m)); }

    if (!isObj(obs)) {
      err('NOT_AN_OBJECT', '', 'Observation must be a JSON object.');
      return finalize(r);
    }
    if (typeof obs.id === 'string') r.id = obs.id;

    Object.keys(obs).forEach(function (k) {
      if (TOP_LEVEL_FIELDS.indexOf(k) === -1) warn('UNKNOWN_FIELD', k, 'Field "' + k + '" is not part of the schema and will be ignored by this module.');
    });

    // --- id, body
    if (isNil(obs.id)) err('MISSING_ID', 'id', 'Observation id is required.');
    else if (typeof obs.id !== 'string' || !ID_RE.test(obs.id)) err('INVALID_ID', 'id', 'Observation id must be 3-128 chars: letters, digits, ". _ : -", starting with a letter or digit.');

    if (isNil(obs.body)) err('MISSING_BODY', 'body', 'Target body is required (Earth, Moon or Mars).');
    else if (BODIES.indexOf(obs.body) === -1) err('INVALID_BODY', 'body', 'Target body "' + obs.body + '" is not one of ' + BODIES.join(', ') + ' (case-sensitive).');

    // --- location
    if (!isObj(obs.location)) {
      err('MISSING_LOCATION', 'location', 'location {latitude, longitude} is required.');
    } else {
      var loc = obs.location;
      if (isNil(loc.latitude)) err('MISSING_LATITUDE', 'location.latitude', 'Latitude is required.');
      else if (!isNum(loc.latitude)) err('INVALID_LATITUDE', 'location.latitude', 'Latitude must be a finite number.');
      else if (loc.latitude < -90 || loc.latitude > 90) err('LATITUDE_OUT_OF_RANGE', 'location.latitude', 'Latitude ' + loc.latitude + ' is outside [-90, 90].');

      if (isNil(loc.longitude)) err('MISSING_LONGITUDE', 'location.longitude', 'Longitude is required.');
      else if (!isNum(loc.longitude)) err('INVALID_LONGITUDE', 'location.longitude', 'Longitude must be a finite number.');
      else if (loc.longitude < -180 || loc.longitude > 180) {
        err('LONGITUDE_OUT_OF_RANGE', 'location.longitude', 'Longitude ' + loc.longitude + ' is outside [-180, 180]. ' +
          (loc.longitude > 180 && loc.longitude <= 360 ? 'It may be a 0-360 east longitude; convert explicitly with longitude360To180() after confirming the source convention.' : ''));
      }
      if (isNil(loc.coordinateSystem)) warn('COORDINATE_SYSTEM_NOT_SUPPLIED', 'location.coordinateSystem', 'Coordinate system / latitude type (e.g. planetocentric vs planetographic) not stated.');
      else if (!isStr(loc.coordinateSystem)) err('INVALID_COORDINATE_SYSTEM', 'location.coordinateSystem', 'coordinateSystem must be a non-empty string.');

      if (!isNil(loc.elevation)) {
        if (!isObj(loc.elevation)) err('INVALID_ELEVATION', 'location.elevation', 'elevation must be {value, unit, datum?}.');
        else {
          if (!isNum(loc.elevation.value)) err('INVALID_ELEVATION', 'location.elevation.value', 'elevation.value must be a finite number.');
          if (['m', 'km'].indexOf(loc.elevation.unit) === -1) err('UNKNOWN_UNIT', 'location.elevation.unit', 'elevation.unit must be "m" or "km".');
          if (isNil(loc.elevation.datum)) warn('ELEVATION_DATUM_NOT_SUPPLIED', 'location.elevation.datum', 'Elevation datum not stated; elevations on different datums are not comparable.');
        }
      }
    }

    // --- feature
    var def = null;
    if (isNil(obs.feature)) err('MISSING_FEATURE', 'feature', 'Environmental feature is required.');
    else if (typeof obs.feature !== 'string') err('INVALID_FEATURE', 'feature', 'feature must be a string.');
    else if (!Object.prototype.hasOwnProperty.call(FEATURE_DEFS, obs.feature)) {
      if (options.allowUnknownFeatures) warn('UNKNOWN_FEATURE', 'feature', 'Feature "' + obs.feature + '" has no unit definition; no unit checks or conversion applied.');
      else err('UNKNOWN_FEATURE', 'feature', 'Feature "' + obs.feature + '" is not defined. Known: ' + Object.keys(FEATURE_DEFS).join(', ') + '.');
    } else def = FEATURE_DEFS[obs.feature];

    if (def && obs.feature === 'aridity_index' && BODIES.indexOf(obs.body) !== -1 && obs.body !== 'Earth') {
      warn('FEATURE_BODY_UNUSUAL', 'feature', 'aridity_index is normally defined for Earth climate data; confirm its definition for ' + obs.body + '.');
    }

    // --- measurement
    var m = obs.measurement;
    var value;
    if (!isObj(m)) {
      err('MISSING_VALUE', 'measurement.value', 'No measurement supplied.');
      err('MISSING_UNIT', 'measurement.unit', 'No measurement unit supplied.');
    } else {
      value = m.value;
      if (isNil(value)) {
        err('MISSING_VALUE', 'measurement.value', 'Measurement value is missing' +
          (isStr(m.missingReason) ? ' (source reason: ' + m.missingReason + ')' : '') + '. Missing is not the same as zero.');
      } else if (!isNum(value)) {
        err('VALUE_NOT_NUMERIC', 'measurement.value', 'Measurement value must be a finite number (got ' + typeof value + ').');
      }
      if (isNil(m.unit)) err('MISSING_UNIT', 'measurement.unit', 'Measurement unit is required.');
      else if (typeof m.unit !== 'string') err('INVALID_UNIT', 'measurement.unit', 'Unit must be a string.');
      else if (def) {
        var probe = isNum(value) ? value : 0;
        var c = convertValue(obs.feature, probe, m.unit);
        if (!c.ok) err(c.code, 'measurement.unit', c.message);
        else if (isNum(value) && def.range) {
          if (c.value < def.range[0] || c.value > def.range[1]) {
            err('VALUE_OUT_OF_RANGE', 'measurement.value', 'Value ' + value + ' ' + m.unit + ' (= ' + c.value + ' ' + c.unit + ') is outside the physically defined range [' +
              def.range[0] + ', ' + def.range[1] + '] ' + c.unit + '.');
          }
        }
      }
      if (isNil(m.method)) warn('METHOD_NOT_SUPPLIED', 'measurement.method', 'Measurement method not stated.');
      else if (!isStr(m.method)) err('INVALID_METHOD', 'measurement.method', 'method must be a non-empty string.');
    }

    // --- uncertainty (missing is NEVER treated as zero)
    if (isNil(obs.uncertainty)) {
      warn('UNCERTAINTY_NOT_SUPPLIED', 'uncertainty', 'No uncertainty supplied: uncertainty is unknown, not zero.');
    } else if (!isObj(obs.uncertainty)) {
      err('INVALID_UNCERTAINTY', 'uncertainty', 'uncertainty must be {value, type, unit?}.');
    } else {
      var u = obs.uncertainty;
      if (!isNum(u.value) || u.value < 0) err('INVALID_UNCERTAINTY', 'uncertainty.value', 'uncertainty.value must be a finite number >= 0.');
      if (!isStr(u.type)) err('INVALID_UNCERTAINTY', 'uncertainty.type', 'uncertainty.type (e.g. "standard_deviation", as stated by the source) is required.');
      if (!isNil(u.unit) && isObj(m) && u.unit !== m.unit) err('UNCERTAINTY_UNIT_MISMATCH', 'uncertainty.unit', 'uncertainty.unit must equal measurement.unit (or be omitted).');
      if (isNum(u.value) && u.value === 0) warn('UNCERTAINTY_ZERO', 'uncertainty.value', 'Uncertainty of exactly 0 was supplied; confirm the source states zero rather than "not reported".');
    }

    // --- time
    if (isNil(obs.time)) {
      warn('TIME_NOT_SUPPLIED', 'time', 'No observation time / collection period supplied.' +
        (obs.feature === 'temperature_mean' ? ' A mean temperature is meaningless without its averaging period.' : ''));
    } else if (!isObj(obs.time) || (isNil(obs.time.start) && isNil(obs.time.end))) {
      err('INVALID_TIME', 'time', 'time must be {start?, end?} with at least one ISO 8601 value.');
    } else {
      ['start', 'end'].forEach(function (k) {
        if (!isNil(obs.time[k]) && !isValidIso(obs.time[k])) err('INVALID_TIME', 'time.' + k, 'time.' + k + ' is not a valid ISO 8601 date/datetime.');
      });
      if (isValidIso(obs.time.start) && isValidIso(obs.time.end) && isoToMs(obs.time.start) > isoToMs(obs.time.end)) {
        err('INVALID_TIME', 'time', 'time.start is after time.end.');
      }
    }

    // --- spatial resolution
    if (isNil(obs.spatialResolution)) {
      warn('RESOLUTION_NOT_SUPPLIED', 'spatialResolution', 'No spatial resolution supplied.' +
        ((obs.feature === 'slope' || obs.feature === 'ruggedness') ? ' Slope and ruggedness are scale-dependent; they cannot be compared without it.' : ''));
    } else if (!isObj(obs.spatialResolution) || !isNum(obs.spatialResolution.value) || obs.spatialResolution.value <= 0 ||
      RESOLUTION_UNITS.indexOf(obs.spatialResolution.unit) === -1) {
      err('INVALID_RESOLUTION', 'spatialResolution', 'spatialResolution must be {value > 0, unit in ' + RESOLUTION_UNITS.join('/') + '}.');
    } else if (!isNil(obs.spatialResolution.axisValues)) {
      var av = obs.spatialResolution.axisValues, axesValid = isObj(av) &&
        (obs.spatialResolution.unit === 'deg'
          ? isNum(av.latitude) && av.latitude > 0 && isNum(av.longitude) && av.longitude > 0
          : isNum(av.x) && av.x > 0 && isNum(av.y) && av.y > 0);
      if (!axesValid) err('INVALID_RESOLUTION_AXES', 'spatialResolution.axisValues',
        obs.spatialResolution.unit === 'deg'
          ? 'Angular axisValues must provide positive latitude and longitude increments in degrees.'
          : 'Linear axisValues must provide positive x and y increments in the stated unit.');
    }

    // --- dataStatus + synthetic labelling
    var status = obs.dataStatus;
    if (isNil(status)) err('MISSING_DATA_STATUS', 'dataStatus', 'dataStatus is required (' + DATA_STATUSES.join(', ') + ').');
    else if (DATA_STATUSES.indexOf(status) === -1) err('INVALID_DATA_STATUS', 'dataStatus', 'dataStatus "' + status + '" is not one of ' + DATA_STATUSES.join(', ') + '.');
    if (!isNil(obs.synthetic) && typeof obs.synthetic !== 'boolean') err('INVALID_SYNTHETIC_FLAG', 'synthetic', 'synthetic must be true or false.');
    if (obs.synthetic === true && (status === 'observed' || status === 'derived')) {
      err('SYNTHETIC_MARKED_AS_REAL', 'dataStatus', 'A synthetic record cannot have dataStatus "' + status + '"; use "illustrative" or "simulated".');
    }

    // --- provenance
    var p = obs.provenance;
    if (!isObj(p)) {
      err('MISSING_PROVENANCE', 'provenance', 'provenance {sourceName, ...} is required.');
    } else {
      if (!isStr(p.sourceName)) err('MISSING_SOURCE_NAME', 'provenance.sourceName', 'provenance.sourceName is required.');
      if (!isNil(p.sourceUrl) && !isHttpUrl(p.sourceUrl)) err('INVALID_URL', 'provenance.sourceUrl', 'provenance.sourceUrl is not a valid http(s) URL.');
      ['publishedAt', 'accessedAt'].forEach(function (k) {
        if (!isNil(p[k]) && !isValidIso(p[k])) err('INVALID_DATE', 'provenance.' + k, 'provenance.' + k + ' is not a valid ISO 8601 date.');
      });
      if (status === 'observed' || status === 'derived') {
        if (!isStr(p.datasetId)) err('INCOMPLETE_PROVENANCE', 'provenance.datasetId', 'Observed/derived records require provenance.datasetId.');
        if (isNil(p.sourceUrl)) err('INCOMPLETE_PROVENANCE', 'provenance.sourceUrl', 'Observed/derived records require provenance.sourceUrl.');
        if (isNil(p.publishedAt) && isNil(p.accessedAt)) warn('SOURCE_DATE_NOT_SUPPLIED', 'provenance', 'Neither publishedAt nor accessedAt supplied.');
      } else if (isNil(p.datasetId)) {
        warn('DATASET_ID_NOT_SUPPLIED', 'provenance.datasetId', 'No datasetId supplied.');
      }
    }

    // --- processing history
    var ph = obs.processingHistory;
    if (!isNil(ph)) {
      if (!Array.isArray(ph)) err('INVALID_PROCESSING_HISTORY', 'processingHistory', 'processingHistory must be an array.');
      else ph.forEach(function (s, i) {
        if (!isObj(s) || !isStr(s.step) || !isStr(s.description)) err('INVALID_PROCESSING_HISTORY', 'processingHistory[' + i + ']', 'Each step needs {step, description}.');
        else if (!isNil(s.at) && !isValidIso(s.at)) err('INVALID_PROCESSING_HISTORY', 'processingHistory[' + i + '].at', 'Step "at" must be ISO 8601.');
      });
    }
    if (status === 'derived' && (!Array.isArray(ph) || ph.length === 0)) {
      err('DERIVED_WITHOUT_HISTORY', 'processingHistory', 'Derived records must document how they were derived (non-empty processingHistory).');
    }

    // --- limitations
    var lim = obs.limitations;
    if (!isNil(lim) && (!Array.isArray(lim) || lim.some(function (x) { return !isStr(x); }))) {
      err('INVALID_LIMITATIONS', 'limitations', 'limitations must be an array of non-empty strings.');
    }
    if ((status === 'simulated' || status === 'illustrative') && (!Array.isArray(lim) || lim.length === 0)) {
      err('LIMITATIONS_REQUIRED', 'limitations', 'Simulated/illustrative records must state their limitations (non-empty limitations array).');
    }

    if (!isNil(obs.quality) && !isObj(obs.quality)) err('INVALID_QUALITY', 'quality', 'quality must be an object (source-supplied flags/notes).');

    // --- registry cross-check (optional)
    if (options.registry && isObj(p) && isStr(p.datasetId)) {
      var ds = options.registry.get(p.datasetId);
      if (!ds) warn('DATASET_NOT_REGISTERED', 'provenance.datasetId', 'Dataset "' + p.datasetId + '" is not in the registry.');
      else {
        if (BODIES.indexOf(obs.body) !== -1 && ds.bodies.indexOf(obs.body) === -1) err('DATASET_BODY_MISMATCH', 'body', 'Registry says dataset "' + ds.id + '" covers ' + ds.bodies.join('/') + ', not ' + obs.body + '.');
        if (typeof obs.feature === 'string' && ds.features.indexOf(obs.feature) === -1) warn('DATASET_FEATURE_NOT_LISTED', 'feature', 'Feature "' + obs.feature + '" is not listed for dataset "' + ds.id + '" in the registry.');
        if (ds.verification.status === 'unverified') warn('DATASET_UNVERIFIED', 'provenance.datasetId', 'Dataset "' + ds.id + '" is registered but UNVERIFIED.');
      }
    }

    return finalize(r);
  }

  /** Validate many; later duplicates of an id are rejected. */
  function validateCollection(list, options) {
    var seen = {};
    return (Array.isArray(list) ? list : []).map(function (o, i) {
      var r = validateObservation(o, options);
      r.index = i;
      if (r.id) {
        if (Object.prototype.hasOwnProperty.call(seen, r.id)) {
          r.errors.push(makeIssue('DUPLICATE_ID', 'id', 'Duplicate id "' + r.id + '" (first seen at index ' + seen[r.id] + ').'));
          finalize(r);
        } else seen[r.id] = i;
      }
      return r;
    });
  }

  /** Human-readable explanation of a validation result. */
  function explain(result) {
    var lines = [(result.id || '(no id)') + ': ' + result.status.toUpperCase()];
    result.errors.forEach(function (e) { lines.push('  ERROR   ' + e.code + ' [' + e.field + '] ' + e.message); });
    result.warnings.forEach(function (w) { lines.push('  warning ' + w.code + ' [' + w.field + '] ' + w.message); });
    return lines.join('\n');
  }

  // ------------------------------------------------------------ normalization
  /**
   * Normalize one valid observation to canonical units. Does not mutate the input.
   * options: validation options plus { now } (ISO string recorded on the processing step; omitted if absent,
   * so results stay deterministic).
   * Returns { ok, observation|null, validation, normalizationWarnings[] }.
   * Only status==='valid' records are normalized.
   */
  function normalizeObservation(obs, options) {
    options = options || {};
    var validation = validateObservation(obs, options);
    if (validation.status !== 'valid') return { ok: false, observation: null, validation: validation, normalizationWarnings: [] };

    var out = clone(obs);
    var warnings = [];
    var m = out.measurement;
    var original = m.original ? clone(m.original) : { value: m.value, unit: m.unit };

    if (FEATURE_DEFS[out.feature]) {
      var c = convertValue(out.feature, m.value, m.unit);
      if (!c.ok) return { ok: false, observation: null, validation: validation, normalizationWarnings: [makeIssue(c.code, 'measurement.unit', c.message)] };
      var converted = !(c.rule === null || c.rule === 'identity');
      if (converted) {
        m.value = c.value;
        m.unit = c.unit;
        m.conversion = { from: original.unit, to: c.unit, rule: c.rule };
        if (out.uncertainty) {
          if (c.linear && c.factor !== null) {
            out.uncertainty.value = out.uncertainty.value * c.factor;
            out.uncertainty.unit = c.unit;
          } else {
            m.conversion.droppedUncertainty = clone(out.uncertainty);
            out.uncertainty = null;
            warnings.push(makeIssue('UNCERTAINTY_NOT_CONVERTED', 'uncertainty',
              'Conversion "' + c.rule + '" is non-linear; the supplied uncertainty was not converted and is kept only in measurement.conversion.droppedUncertainty.'));
          }
        }
        out.processingHistory = (out.processingHistory || []).concat([{
          step: 'unit_normalization',
          description: 'Converted ' + original.value + ' ' + original.unit + ' to ' + c.unit + ' using: ' + c.rule + '.',
          tool: 'analog-data-core.js v' + VERSION,
          at: isStr(options.now) && isValidIso(options.now) ? options.now : undefined
        }]).map(function (s) { if (s.at === undefined) delete s.at; return s; });
      }
    }
    m.original = original;
    return { ok: true, observation: out, validation: validation, normalizationWarnings: warnings };
  }

  /**
   * Validate + normalize a list. Returns
   * { accepted: [normalized observations], incomplete: [{observation, validation}], rejected: [{observation, validation}], results }.
   */
  function ingest(list, options) {
    list = Array.isArray(list) ? list : [];
    var results = validateCollection(list, options);
    var out = { accepted: [], incomplete: [], rejected: [], results: results };
    results.forEach(function (r, i) {
      if (r.status === 'valid') {
        var n = normalizeObservation(list[i], options);
        if (n.ok) { out.accepted.push(n.observation); r.normalizationWarnings = n.normalizationWarnings; }
        else { r.errors = r.errors.concat(n.normalizationWarnings); finalize(r); out.rejected.push({ observation: list[i], validation: r }); }
      } else if (r.status === 'incomplete') out.incomplete.push({ observation: list[i], validation: r });
      else out.rejected.push({ observation: list[i], validation: r });
    });
    return out;
  }

  /** Deterministic id from key fields. Source-specific ids are preferable when the source provides them. */
  function buildObservationId(parts) {
    function fmt(x) { return (x < 0 ? 'm' : 'p') + Math.abs(x).toFixed(4).replace('.', 'd'); }
    return [parts.datasetId, parts.body, parts.feature, 'lat' + fmt(parts.latitude), 'lon' + fmt(parts.longitude), parts.time || 'notime']
      .map(function (s) { return String(s).replace(/[^A-Za-z0-9._-]/g, '_'); }).join('.');
  }

  // ----------------------------------------------------------------- registry
  var DATASET_ACCESS_METHODS = ['unknown', 'file_download', 'http_api', 'manual_import', 'embedded_fixture'];
  var VERIFICATION_STATUSES = ['verified', 'unverified', 'not_applicable'];

  function validateDatasetDescriptor(d) {
    var errors = [], warnings = [];
    function err(c, f, m) { errors.push(makeIssue(c, f, m)); }
    function warn(c, f, m) { warnings.push(makeIssue(c, f, m)); }
    if (!isObj(d)) { err('NOT_AN_OBJECT', '', 'Dataset descriptor must be an object.'); return { valid: false, errors: errors, warnings: warnings }; }
    if (!isStr(d.id) || !ID_RE.test(d.id)) err('INVALID_ID', 'id', 'Dataset id must match the observation id pattern.');
    if (!isStr(d.name)) err('MISSING_NAME', 'name', 'name is required.');
    if (!isStr(d.organization)) err('MISSING_ORGANIZATION', 'organization', 'organization is required (use "unknown" if not established).');
    if (['real', 'synthetic'].indexOf(d.kind) === -1) err('INVALID_KIND', 'kind', 'kind must be "real" or "synthetic".');
    if (!Array.isArray(d.bodies) || d.bodies.length === 0 || d.bodies.some(function (b) { return BODIES.indexOf(b) === -1; })) err('INVALID_BODIES', 'bodies', 'bodies must be a non-empty subset of ' + BODIES.join(', ') + '.');
    if (!Array.isArray(d.features) || d.features.some(function (f) { return typeof f !== 'string'; })) err('INVALID_FEATURES', 'features', 'features must be an array of strings.');
    if (!isObj(d.access) || DATASET_ACCESS_METHODS.indexOf(d.access.method) === -1) err('INVALID_ACCESS', 'access.method', 'access.method must be one of ' + DATASET_ACCESS_METHODS.join(', ') + '.');
    else if (!isNil(d.access.url) && !isHttpUrl(d.access.url)) err('INVALID_URL', 'access.url', 'access.url is not a valid http(s) URL.');
    if (!isNil(d.documentationUrl) && !isHttpUrl(d.documentationUrl)) err('INVALID_URL', 'documentationUrl', 'documentationUrl is not a valid http(s) URL.');
    if (!Array.isArray(d.limitations)) err('INVALID_LIMITATIONS', 'limitations', 'limitations must be an array (may be empty only for verified datasets).');
    var v = d.verification;
    if (!isObj(v) || VERIFICATION_STATUSES.indexOf(v.status) === -1) err('INVALID_VERIFICATION', 'verification.status', 'verification.status must be one of ' + VERIFICATION_STATUSES.join(', ') + '.');
    else {
      if (v.status === 'verified' && (!isHttpUrl(d.documentationUrl) || !isValidIso(v.checkedAt))) err('VERIFIED_WITHOUT_EVIDENCE', 'verification', '"verified" requires documentationUrl and verification.checkedAt (ISO date).');
      if (v.status === 'unverified' && (!Array.isArray(v.toCheck) || v.toCheck.length === 0)) err('UNVERIFIED_WITHOUT_TODO', 'verification.toCheck', '"unverified" datasets must list what has to be checked.');
      if (d.kind === 'synthetic' && v.status === 'verified') err('SYNTHETIC_VERIFIED', 'verification.status', 'A synthetic dataset cannot be "verified"; use "not_applicable".');
    }
    if (isObj(d.coverage)) {
      ['spatial', 'temporal'].forEach(function (k) { if (isNil(d.coverage[k])) warn('COVERAGE_UNESTABLISHED', 'coverage.' + k, 'Coverage.' + k + ' is not established; do not assume coverage.'); });
    } else warn('COVERAGE_UNESTABLISHED', 'coverage', 'No coverage information; do not assume coverage.');
    return { valid: errors.length === 0, errors: errors, warnings: warnings };
  }

  function createRegistry(initial) {
    var store = {};
    var api = {
      register: function (descriptor) {
        var v = validateDatasetDescriptor(descriptor);
        if (!v.valid) return { ok: false, errors: v.errors, warnings: v.warnings };
        if (Object.prototype.hasOwnProperty.call(store, descriptor.id)) return { ok: false, errors: [makeIssue('DUPLICATE_DATASET', 'id', 'Dataset "' + descriptor.id + '" already registered.')], warnings: [] };
        store[descriptor.id] = clone(descriptor);
        return { ok: true, errors: [], warnings: v.warnings };
      },
      get: function (id) { return Object.prototype.hasOwnProperty.call(store, id) ? clone(store[id]) : null; },
      has: function (id) { return Object.prototype.hasOwnProperty.call(store, id); },
      list: function () { return Object.keys(store).sort().map(function (k) { return clone(store[k]); }); },
      /** Datasets that DECLARE a body+feature. Declared, not verified: check verification.status. */
      findByBodyFeature: function (body, feature) {
        return api.list().filter(function (d) { return d.bodies.indexOf(body) !== -1 && d.features.indexOf(feature) !== -1; });
      }
    };
    (initial || []).forEach(function (d) { api.register(d); });
    return api;
  }

  var UNVERIFIED_NOTE = 'Entry written from general knowledge while offline; nothing here has been checked against official documentation.';
  function placeholder(id, name, org, bodies, features, notes) {
    return {
      id: id, name: name, organization: org, kind: 'real', bodies: bodies, features: features,
      units: null,
      coverage: { spatial: null, temporal: null },
      access: { method: 'unknown', url: null },
      documentationUrl: null,
      license: { text: null, verified: false },
      verification: { status: 'unverified', checkedAt: null,
        toCheck: ['Locate and record the official documentation URL', 'Confirm the products, units and feature list', 'Confirm spatial/temporal coverage', 'Confirm licence / usage terms', 'Confirm the access method'] },
      limitations: [UNVERIFIED_NOTE].concat(notes || [])
    };
  }

  /** Built-in registry entries. ALL real datasets are UNVERIFIED placeholders; no URLs or endpoints are asserted. */
  var BUILTIN_DATASETS = [
    placeholder('LRO-LOLA', 'LRO Lunar Orbiter Laser Altimeter topography (placeholder)', 'NASA (to confirm)', ['Moon'], ['elevation', 'slope'], ['Slope would be derived from elevation; baseline and method must be recorded per observation.']),
    placeholder('LRO-DIVINER', 'LRO Diviner lunar surface temperature (placeholder)', 'NASA / instrument team (to confirm)', ['Moon'], ['temperature_mean'], ['Instruments measure radiance/brightness temperature; a mean temperature would be derived and needs an averaging period.']),
    placeholder('MGS-MOLA', 'Mars Global Surveyor MOLA topography (placeholder)', 'NASA (to confirm)', ['Mars'], ['elevation', 'slope'], ['Slope would be derived from elevation.']),
    placeholder('EARTH-DEM-PLACEHOLDER', 'Earth digital elevation model (placeholder; specific product not chosen)', 'unknown', ['Earth'], ['elevation', 'slope', 'ruggedness'], ['No specific Earth DEM product has been selected or verified.']),
    placeholder('EARTH-CLIMATE-PLACEHOLDER', 'Earth climate surface (placeholder; specific product not chosen)', 'unknown', ['Earth'], ['temperature_mean', 'aridity_index'], ['No specific Earth climate product has been selected or verified. Aridity would be derived and its definition must be recorded.']),
    {
      id: 'SYNTH-FIXTURE-v1', name: 'Paradigm Shift synthetic fixtures', organization: 'Paradigm Shift project (self-authored)',
      kind: 'synthetic', bodies: ['Earth', 'Moon', 'Mars'], features: Object.keys(FEATURE_DEFS), units: null,
      coverage: { spatial: 'none (invented values)', temporal: 'none (invented values)' },
      access: { method: 'embedded_fixture', url: null }, documentationUrl: null,
      license: { text: 'Project-authored; no external licence applies', verified: true },
      verification: { status: 'not_applicable', checkedAt: null, toCheck: [] },
      limitations: ['SYNTHETIC: every value is invented for testing. Must never be presented as a measurement or as NASA data.']
    }
  ];

  function defaultRegistry() { return createRegistry(BUILTIN_DATASETS); }

  // ----------------------------------------------------------------- adapters
  /**
   * Adapter interface (all members required):
   *   id: string                      unique adapter id
   *   datasetId: string               registry id of the dataset it reads
   *   load(options): Promise<raw>     fetch/read raw data (may reject)
   *   toObservations(raw, ctx): Observation[]   pure conversion to the normalized model (may throw)
   * Adapters must NOT validate or normalize; runAdapter() does that so every source goes through the same checks.
   */
  function validateAdapter(a) {
    var errors = [];
    if (!isObj(a)) return { valid: false, errors: [makeIssue('NOT_AN_OBJECT', '', 'Adapter must be an object.')] };
    if (!isStr(a.id)) errors.push(makeIssue('MISSING_ID', 'id', 'Adapter id is required.'));
    if (!isStr(a.datasetId)) errors.push(makeIssue('MISSING_DATASET_ID', 'datasetId', 'Adapter datasetId is required.'));
    if (typeof a.load !== 'function') errors.push(makeIssue('MISSING_LOAD', 'load', 'Adapter.load must be a function returning a Promise.'));
    if (typeof a.toObservations !== 'function') errors.push(makeIssue('MISSING_TO_OBSERVATIONS', 'toObservations', 'Adapter.toObservations must be a function.'));
    return { valid: errors.length === 0, errors: errors };
  }

  /**
   * Run an adapter through load -> toObservations -> validation -> normalization. Never throws.
   * options: { registry, loadOptions, ...validation options }
   */
  async function runAdapter(adapter, options) {
    options = options || {};
    var report = { ok: false, adapterId: isObj(adapter) ? adapter.id || null : null, accepted: [], incomplete: [], rejected: [], failures: [], summary: null };
    var check = validateAdapter(adapter);
    if (!check.valid) { report.failures.push({ stage: 'interface', message: check.errors.map(function (e) { return e.message; }).join(' ') }); return report; }

    var raw;
    try { raw = await adapter.load(options.loadOptions || {}); }
    catch (e) { report.failures.push({ stage: 'load', message: 'Adapter "' + adapter.id + '" failed to load data: ' + (e && e.message ? e.message : String(e)) }); return report; }

    var observations;
    try { observations = adapter.toObservations(raw, { datasetId: adapter.datasetId }); }
    catch (e) { report.failures.push({ stage: 'convert', message: 'Adapter "' + adapter.id + '" failed to convert raw data: ' + (e && e.message ? e.message : String(e)) }); return report; }
    if (!Array.isArray(observations)) { report.failures.push({ stage: 'convert', message: 'Adapter.toObservations must return an array.' }); return report; }

    var res = ingest(observations, options);
    report.accepted = res.accepted; report.incomplete = res.incomplete; report.rejected = res.rejected;
    report.summary = summarizeObservations(observations, options);
    report.ok = true;
    return report;
  }

  /** Offline adapter for already-normalized JSON records (e.g. sample-observations.json). Not a live-data adapter. */
  function createStaticAdapter(spec) {
    return {
      id: spec.id, datasetId: spec.datasetId,
      load: function () { return Promise.resolve(clone(spec.records)); },
      toObservations: function (raw) { return clone(raw); }
    };
  }

  // ---------------------------------------------------------- summaries
  function has(v) { return !isNil(v) && !(typeof v === 'string' && v.trim() === ''); }
  function frac(n, d) { return d === 0 ? null : n / d; }

  /**
   * Coverage / uncertainty / provenance summary. Counts only; makes no scientific judgement.
   * Returns { counts, missingMeasurements, featuresAvailable, provenance, uncertainty, basis, pointSampleExtent, warningCounts, errorCounts }.
   */
  function summarizeObservations(observations, options) {
    var list = Array.isArray(observations) ? observations : [];
    var results = validateCollection(list, options);
    var counts = { total: list.length, valid: 0, incomplete: 0, invalid: 0 };
    var missing = [], features = {}, extent = {}, statusCounts = { observed: 0, derived: 0, simulated: 0, illustrative: 0 };
    var warningCounts = {}, errorCounts = {};
    var unc = { withUncertainty: 0, withoutUncertainty: 0, zeroUncertaintySupplied: 0, types: {}, note: 'Records without uncertainty have UNKNOWN uncertainty, not zero. Only valid records are counted.' };
    var syntheticValid = 0;

    results.forEach(function (r, i) {
      counts[r.status] += 1;
      r.warnings.forEach(function (w) { warningCounts[w.code] = (warningCounts[w.code] || 0) + 1; });
      r.errors.forEach(function (e) { errorCounts[e.code] = (errorCounts[e.code] || 0) + 1; });
      var o = list[i];
      if (r.missingMeasurement) missing.push({ id: r.id, body: isObj(o) ? o.body || null : null, feature: isObj(o) ? o.feature || null : null,
        reason: isObj(o) && isObj(o.measurement) && isStr(o.measurement.missingReason) ? o.measurement.missingReason : null });
      if (r.status !== 'valid') return;

      var key = o.body + '/' + o.feature;
      features[key] = (features[key] || 0) + 1;
      statusCounts[o.dataStatus] += 1;
      if (o.synthetic === true) syntheticValid += 1;
      if (o.uncertainty) {
        unc.withUncertainty += 1;
        unc.types[o.uncertainty.type] = (unc.types[o.uncertainty.type] || 0) + 1;
        if (o.uncertainty.value === 0) unc.zeroUncertaintySupplied += 1;
      } else unc.withoutUncertainty += 1;
      var e = extent[key] || (extent[key] = { count: 0, minLat: Infinity, maxLat: -Infinity, minLon: Infinity, maxLon: -Infinity });
      e.count += 1;
      e.minLat = Math.min(e.minLat, o.location.latitude); e.maxLat = Math.max(e.maxLat, o.location.latitude);
      e.minLon = Math.min(e.minLon, o.location.longitude); e.maxLon = Math.max(e.maxLon, o.location.longitude);
    });

    // provenance completeness over every record that is at least an object
    var objs = list.filter(isObj);
    function countWhere(fn) { return objs.filter(function (o) { try { return fn(o); } catch (e) { return false; } }).length; }
    var n = objs.length;
    var prov = {
      denominator: n,
      sourceName: countWhere(function (o) { return has(o.provenance.sourceName); }),
      datasetId: countWhere(function (o) { return has(o.provenance.datasetId); }),
      sourceUrl: countWhere(function (o) { return has(o.provenance.sourceUrl); }),
      sourceDate: countWhere(function (o) { return has(o.provenance.publishedAt) || has(o.provenance.accessedAt); }),
      method: countWhere(function (o) { return has(o.measurement.method); }),
      time: countWhere(function (o) { return has(o.time); }),
      spatialResolution: countWhere(function (o) { return has(o.spatialResolution); }),
      fullyDocumented: countWhere(function (o) {
        var p = o.provenance; return has(p.sourceName) && has(p.datasetId) && has(p.sourceUrl) && (has(p.publishedAt) || has(p.accessedAt));
      })
    };
    prov.fullyDocumentedFraction = frac(prov.fullyDocumented, n);

    var validTotal = counts.valid;
    var nonObserved = statusCounts.simulated + statusCounts.illustrative;
    var statement;
    if (validTotal === 0) statement = 'No valid records: nothing can be said about observed, derived, simulated or illustrative data.';
    else {
      statement = 'Based on ' + validTotal + ' valid record(s): ' + statusCounts.observed + ' observed, ' + statusCounts.derived + ' derived, ' +
        statusCounts.simulated + ' simulated, ' + statusCounts.illustrative + ' illustrative.';
      if (nonObserved > 0) statement += ' Contains simulated/illustrative data: results must not be presented as measurements.';
      if (syntheticValid > 0) statement += ' ' + syntheticValid + ' record(s) are flagged synthetic.';
      if (statusCounts.derived > 0) statement += ' Derived values inherit the limitations of their processing history.';
    }

    return {
      counts: counts,
      missingMeasurements: missing,
      featuresAvailable: features,
      provenance: prov,
      uncertainty: unc,
      basis: { dataStatusCounts: statusCounts, syntheticValid: syntheticValid, containsSimulatedOrIllustrative: nonObserved > 0,
        onlyObserved: validTotal > 0 && statusCounts.observed === validTotal, statement: statement },
      pointSampleExtent: Object.keys(extent).reduce(function (acc, k) {
        acc[k] = Object.assign({}, extent[k], { note: 'Bounding box of point samples only (naive; ignores antimeridian). It does NOT establish coverage of the area inside it.' });
        return acc;
      }, {}),
      warningCounts: warningCounts,
      errorCounts: errorCounts
    };
  }

  /**
   * Is there any valid observation of (body, feature) near a point? Reports what exists; says nothing about
   * unsampled places. Uses BODY_MEAN_RADIUS_KM (unverified constants) and a spherical great-circle distance.
   */
  function coverageNear(observations, body, feature, latitude, longitude, radiusKm) {
    var R = BODY_MEAN_RADIUS_KM[body];
    if (!R) throw new RangeError('Unknown body: ' + body);
    var toRad = Math.PI / 180, nearest = null, count = 0;
    (observations || []).forEach(function (o) {
      if (!isObj(o) || o.body !== body || o.feature !== feature || !validateObservation(o).valid) return;
      var p1 = latitude * toRad, p2 = o.location.latitude * toRad;
      var dl = (o.location.longitude - longitude) * toRad, dp = p2 - p1;
      var a = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
      var km = 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
      if (km <= radiusKm) count += 1;
      if (nearest === null || km < nearest) nearest = km;
    });
    return { count: count, nearestKm: nearest, radiusKm: radiusKm,
      note: count === 0 ? 'No valid observation within the radius. This is absence of samples, not evidence of absence of the feature.' : 'Point samples exist within the radius; this does not establish continuous coverage.' };
  }

  /**
   * Group VALID observations by body/feature. Pure grouping: no averaging, no scoring.
   * Use this as the hand-off point to a separate matching/scoring layer.
   */
  function groupByFeature(observations) {
    var groups = {};
    (observations || []).forEach(function (o) {
      if (!validateObservation(o).valid) return;
      var k = o.body + '/' + o.feature;
      var g = groups[k] || (groups[k] = { body: o.body, feature: o.feature, units: [], dataStatuses: {}, ids: [] });
      if (g.units.indexOf(o.measurement.unit) === -1) g.units.push(o.measurement.unit);
      g.dataStatuses[o.dataStatus] = (g.dataStatuses[o.dataStatus] || 0) + 1;
      g.ids.push(o.id);
    });
    return groups;
  }

  // ------------------------------------------------------------------ exports
  return {
    VERSION: VERSION, SCHEMA_VERSION: SCHEMA_VERSION,
    BODIES: BODIES, DATA_STATUSES: DATA_STATUSES, FEATURE_DEFS: FEATURE_DEFS, BUILTIN_DATASETS: BUILTIN_DATASETS,
    validateObservation: validateObservation, validateCollection: validateCollection, explain: explain,
    convertValue: convertValue, normalizeObservation: normalizeObservation, ingest: ingest,
    longitude360To180: longitude360To180, buildObservationId: buildObservationId,
    validateDatasetDescriptor: validateDatasetDescriptor, createRegistry: createRegistry, defaultRegistry: defaultRegistry,
    validateAdapter: validateAdapter, runAdapter: runAdapter, createStaticAdapter: createStaticAdapter,
    summarizeObservations: summarizeObservations, coverageNear: coverageNear, groupByFeature: groupByFeature
  };
}));

