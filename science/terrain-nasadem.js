/*!
 * terrain-nasadem.js (v0.1.0). Numerical terrain analysis from user-imported NASADEM_HGT tiles. Earth only.
 * Pure functions, no DOM, no network, no clock (callers pass `now`). Works in a browser and in Node.
 *
 * VERIFIED about the product (NASA data.nasa.gov / LP DAAC pages and the Earth Engine catalogue, read 2026-11):
 *   NASADEM Merged DEM Global 1 arc second V001 (NASADEM_HGT), DOI 10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001, page https://lpdaac.usgs.gov/products/nasadem_hgtv001/
 *   1 arc-second (30 m) 1x1 degree tiles, land between 60N and 56S; integer heights in the merged void-free files are relative to the EGM96 geoid;
 *   derived from SRTM (acquired 11 to about 22 Feb 2000) reprocessed with ASTER GDEM, ICESat GLAS and PRISM; layers: DEM, NUM (source / interpolation flag), water mask.
 *   .hgt = headerless 3601 x 3601 signed 16-bit big-endian rows from north to south; void = -32768 (SRTM HGT description).
 * The NASADEM User Guide confirms .num is a same-geometry 8-bit (0-255) class raster; 250 = interpolation, 251 = quad-edge averaging, 255 = ERROR.
 * Per-pixel vertical uncertainty is not provided (reported as unknown, never as zero). See https://lpdaac.usgs.gov/documents/2237/NASADEM_User_Guide_V13.pdf.
 * Mars (MOLA) and the Moon (LOLA) are NOT handled here: NASADEM must never be used for them (see ADAPTERS).
 */
(function (root, factory) { if (typeof module === "object" && module.exports) module.exports = factory(); else root.EAETerrain = factory(); }(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  var N = 3601, VOID = -32768, A = 6378137.0, E2 = 0.00669437999014, D2R = Math.PI / 180, ARC = D2R / 3600;
  var DATASET = { name: "NASADEM Merged DEM Global 1 arc second V001 (NASADEM_HGT)", provider: "NASA JPL / LP DAAC (MEaSUREs)", version: "V001", doi: "10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001", sourceUrl: "https://lpdaac.usgs.gov/products/nasadem_hgtv001/", resolution: "1 arc-second (about 30 m)",
    crs: "geographic latitude/longitude; horizontal WGS84 (as for SRTM HGT)", verticalDatum: "EGM96 geoid (integer heights of the merged void-free DEM)", acquisition: "SRTM, 2000-02-11 to 2000-02-21 (NASA Earthdata product temporal extent); NASADEM reprocessing released 2020", coverage: "land between 60 N and 56 S",
    licence: "NASA data: free for any purpose per the NASA Data and Information Policy (confirm on the product page)",
    limitations: ["SRTM is C-band radar: heights are surface heights (canopy, buildings), not bare earth.", "30 m sampling smooths terrain; steep local slopes are underestimated.", "A single 2000 snapshot: later change is not represented.", "Void filling uses other models; the NUM layer marks them (import the .num tile to quantify).", "No per-pixel vertical uncertainty is provided, so uncertainty is unknown, not zero.", "Heights are relative to a geoid, not an ellipsoid."] };
  var ADAPTERS = [{ body: "Earth", id: "NASADEM_HGT + NUM", status: "implemented with strict source mask", note: "user-imported paired .hgt/.num tiles; cross-scale comparison uses only NUM classes 1–23 (SRTM source cells), excluding water and all fill/interpolation classes" },
    { body: "Mars", id: "MOLA", status: "user-imported geographic grid only", note: "MOLA MEGDR topography must be converted using its PDS label scale/offset and imported with planetocentric latitude, east-positive longitude, the product reference radius and vertical datum; no native PDS IMG loader is included" },
    { body: "Moon", id: "LOLA", status: "user-imported geographic grid only", note: "LOLA equirectangular products may be imported after label-based scaling and metadata checks; polar stereographic products for lunar polar work are not supported by this geographic-grid importer" }];

  /* ------------------------------------------------------------ geometry */
  function cellSizeM(latDeg) { var s = Math.sin(latDeg * D2R), w = 1 - E2 * s * s, M = A * (1 - E2) / Math.pow(w, 1.5), Nn = A / Math.sqrt(w); return { dy: M * ARC, dx: Nn * Math.cos(latDeg * D2R) * ARC }; }

  /* ------------------------------------------------------------ file parsing */
  function parseTileName(name) { var m = /([ns])(\d{2})([ew])(\d{3})/i.exec(String(name || "")); if (!m) return null; var lat = +m[2] * (m[1].toLowerCase() === "s" ? -1 : 1), lon = +m[4] * (m[3].toLowerCase() === "w" ? -1 : 1); return lat < -90 || lat > 89 || lon < -180 || lon > 179 ? null : { lat0: lat, lon0: lon }; }
  function parseHgt(buf, name) {
    var t = parseTileName(name); if (!t) return { ok: false, error: "The file name must contain the tile corner, for example n24w070.hgt or NASADEM_HGT_n24w070.hgt." };
    if (!(buf instanceof ArrayBuffer)) return { ok: false, error: "Not a binary file." }; if (buf.byteLength !== N * N * 2) return { ok: false, error: "Size is " + buf.byteLength + " bytes; a NASADEM_HGT tile is " + N * N * 2 + " (3601 x 3601 x 2). 3 arc-second (1201) SRTM tiles and other grids are not NASADEM and are refused." };
    var dv = new DataView(buf), z = new Int16Array(N * N), voids = 0; for (var i = 0; i < z.length; i++) { var v = dv.getInt16(i * 2, false); z[i] = v; if (v === VOID) voids++; }
    return { ok: true, tile: { lat0: t.lat0, lon0: t.lon0, z: z, num: null, name: name, bytes: buf.byteLength, voids: voids } };
  }
  function parseNum(buf, name) { var t = parseTileName(name); if (!t) return { ok: false, error: "The .num file name must contain the tile corner." }; if (!(buf instanceof ArrayBuffer) || buf.byteLength !== N * N) return { ok: false, error: "A .num tile is expected to be " + N * N + " bytes (8-bit, 3601 x 3601); this file is " + (buf && buf.byteLength) + "." }; return { ok: true, lat0: t.lat0, lon0: t.lon0, num: new Uint8Array(buf) }; }

  function summarizeNasademQuality(elevations, num) {
    if (!(elevations instanceof Int16Array) || !(num instanceof Uint8Array) || elevations.length !== num.length || !num.length) {
      return { ok: false, reason: "A complete paired Int16 HGT and Uint8 NUM tile is required." };
    }
    var classes = new Uint32Array(256), srtm = 0, valid = 0, voids = 0, other = 0;
    for (var i = 0; i < num.length; i++) {
      var quality = num[i], elevation = elevations[i];
      classes[quality]++;
      if (quality >= 1 && quality <= 23) {
        srtm++;
        if (elevation === VOID) voids++; else valid++;
      } else if (quality !== 0 && quality !== 255) other++;
    }
    var histogram = {};
    for (var k = 0; k < classes.length; k++) if (classes[k]) histogram[String(k)] = classes[k];
    return {
      ok: true,
      numClassCounts: histogram,
      srtmSourceCellsNum1To23: srtm,
      srtmSourceCellsWithNonVoidElevation: valid,
      srtmSourceVoidCells: voids,
      nonSrtmOrOtherClassCells: other,
      srtmValidElevationFractionOfWholeTile: valid / num.length,
      srtmValidElevationFractionWithinNum1To23: srtm ? valid / srtm : null
    };
  }

  function validateNasademManifest(manifest, importedFiles) {
    function fail(reason) { return { ok: false, reason: reason, verifiedTiles: [] }; }
    try {
    if (!manifest || manifest.schema !== "paradigm-shift.nasadem-source-manifest" || manifest.schemaVersion !== "1.1.0") return fail("Unsupported NASADEM source-manifest schema or version.");
    var d = manifest.dataset || {};
    if (d.shortName !== "NASADEM_HGT" || d.version !== "001" || d.collectionConceptId !== "C2763264762-LPCLOUD" ||
        d.doi !== "10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001" || d.verticalReference !== "EGM96 geoid" ||
        d.elevationUnit !== "m" || d.nativeGrid !== "3601 x 3601 samples per 1-degree tile at 1 arc-second posting") {
      return fail("Manifest dataset identity, version, grid, units or vertical reference does not match NASADEM_HGT V001.");
    }
    var selection = manifest.selection || {}, bbox = selection.boundingBoxWgs84WestSouthEastNorth;
    var granuleIds = selection.cmrGranuleConceptIds, granules = selection.cmrGranules;
    if (selection.selectedCollectionConceptId !== "C2763264762-LPCLOUD" ||
        !Array.isArray(granuleIds) || !granuleIds.length || !Array.isArray(granules) || !granules.length) {
      return fail("Manifest is missing the exact NASA CMR collection and granule provenance.");
    }
    var granuleSeen = new Set(), granuleRecordIds = [];
    granules.forEach(function (granule) {
      if (!granule || typeof granule.conceptId !== "string" ||
          !/^G\d+-LPCLOUD$/.test(granule.conceptId) ||
          granule.collectionConceptId !== "C2763264762-LPCLOUD" ||
          granuleSeen.has(granule.conceptId)) {
        throw new Error("Manifest contains invalid or duplicate CMR granule provenance.");
      }
      granuleSeen.add(granule.conceptId);
      granuleRecordIds.push(granule.conceptId);
    });
    if (granuleIds.some(function (id) { return typeof id !== "string" || !/^G\d+-LPCLOUD$/.test(id); }) ||
        new Set(granuleIds).size !== granuleIds.length ||
        granuleRecordIds.slice().sort().join("|") !== granuleIds.slice().sort().join("|")) {
      return fail("CMR granule concept IDs do not match the unique provenance records.");
    }
    if (!Array.isArray(bbox) || bbox.length !== 4 || bbox.some(function (value) { return !Number.isFinite(value); })) {
      return fail("Manifest researcher-selected WGS84 bounding box is missing or invalid.");
    }
    var west = bbox[0], south = bbox[1], east = bbox[2], north = bbox[3];
    if (!(west >= -180 && west < east && east <= 180 && south >= -56 && south < north && north <= 60 && east - west <= 180)) {
      return fail("Manifest bounding box is outside NASADEM coverage or crosses the antimeridian.");
    }
    if (!Array.isArray(manifest.tiles) || !manifest.tiles.length) return fail("Manifest contains no verified HGT/NUM tile records.");
    var expectedTiles = new Set();
    for (var lat = Math.floor(south); lat < Math.ceil(north); lat++) {
      for (var lon = Math.floor(west); lon < Math.ceil(east); lon++) {
        expectedTiles.add((lat < 0 ? "s" : "n") + String(Math.abs(lat)).padStart(2, "0") +
          (lon < 0 ? "w" : "e") + String(Math.abs(lon)).padStart(3, "0"));
      }
    }
    var declaredTiles = manifest.tiles.map(function (tile) { return String(tile && tile.tile || "").toLowerCase(); });
    if (new Set(declaredTiles).size !== declaredTiles.length ||
        declaredTiles.slice().sort().join("|") !== Array.from(expectedTiles).sort().join("|")) {
      return fail("Manifest tile inventory does not completely match the researcher-selected bounding box.");
    }
    var byName = new Map(), tileByName = new Map(), verifiedTiles = [];
    manifest.tiles.forEach(function (tile) {
      if (!tile || typeof tile.tile !== "string" || !/^[ns]\d{2}[ew]\d{3}$/i.test(tile.tile)) throw new Error("Manifest contains an invalid tile key.");
      var sf = tile.sourceFiles || {}, q = tile.quality || {}, grid = tile.grid || {};
      if (grid.rows !== 3601 || grid.columns !== 3601) throw new Error("Manifest tile " + tile.tile + " does not declare a 3601 x 3601 grid.");
      ["hgt", "num"].forEach(function (role) {
        var f = sf[role];
        if (!f || typeof f.name !== "string" || !Number.isInteger(f.bytes) ||
            !/^[a-f0-9]{64}$/i.test(String(f.sha256 || ""))) throw new Error("Manifest tile " + tile.tile + " has incomplete " + role.toUpperCase() + " file provenance.");
        if (role === "hgt" && f.bytes !== 3601 * 3601 * 2) throw new Error("Manifest HGT byte length is invalid for " + tile.tile + ".");
        if (role === "num" && f.bytes !== 3601 * 3601) throw new Error("Manifest NUM byte length is invalid for " + tile.tile + ".");
        var name = f.name.split(/[\\/]/).pop().toLowerCase();
        if (byName.has(name)) throw new Error("Manifest contains duplicate source filename " + f.name + ".");
        byName.set(name, { file: f, role: role, tile: tile.tile, quality: q });
        tileByName.set(name, tile.tile);
      });
      var classes = q.numClassCounts || {}, classTotal = Object.keys(classes).reduce(function (sum, key) {
        var value = Number(classes[key]); if (!Number.isInteger(value) || value < 0) throw new Error("Manifest contains invalid NUM class counts for " + tile.tile + ".");
        return sum + value;
      }, 0);
      var srtmCount = Object.keys(classes).reduce(function (sum, key) { var n = Number(key); return sum + (n >= 1 && n <= 23 ? Number(classes[key]) : 0); }, 0);
      var valid = q.srtmSourceCellsWithNonVoidElevation, voids = q.srtmSourceVoidCells, declared = q.srtmSourceCellsNum1To23;
      if (classTotal !== 3601 * 3601 || srtmCount !== declared || !Number.isInteger(valid) || !Number.isInteger(voids) ||
          valid < 0 || voids < 0 || valid + voids !== declared || declared > 3601 * 3601) {
        throw new Error("Manifest NUM histogram and conservative SRTM cell counts do not reconcile for " + tile.tile + ".");
      }
      if (Math.abs(q.srtmValidElevationFractionOfWholeTile - valid / (3601 * 3601)) > 1e-12) throw new Error("Manifest valid-cell fraction does not reconcile for " + tile.tile + ".");
    });
    var files = Array.isArray(importedFiles) ? importedFiles : [];
    if (!files.length) return fail("Import the HGT and NUM files described by the manifest before verification.");
    var seen = new Map();
    files.forEach(function (actual) {
      var name = String(actual && actual.file || "").split(/[\\/]/).pop().toLowerCase(), expected = byName.get(name);
      if (!expected) throw new Error("Imported file " + name + " is not listed in the NASADEM source manifest.");
      if (seen.has(name)) throw new Error("Imported source file " + name + " is duplicated.");
      if (actual.bytes !== expected.file.bytes || String(actual.sha256 || "").toLowerCase() !== expected.file.sha256.toLowerCase()) {
        throw new Error("Imported " + expected.role.toUpperCase() + " file " + name + " does not match the manifest byte length and SHA-256 checksum.");
      }
      if (expected.role === "num") {
        var sourceQuality = actual.sourceQuality, declaredQuality = expected.quality || {};
        if (!sourceQuality || sourceQuality.ok !== true) throw new Error("Imported NUM file " + name + " has no recomputed HGT/NUM quality summary.");
        function sameCounts(a, b) {
          var keys = Object.keys(a || {}).concat(Object.keys(b || {}));
          return keys.every(function (key) { return Number((a || {})[key] || 0) === Number((b || {})[key] || 0); });
        }
        ["numClassCounts", "srtmSourceCellsNum1To23", "srtmSourceCellsWithNonVoidElevation",
          "srtmSourceVoidCells", "nonSrtmOrOtherClassCells"].forEach(function (field) {
          if (field === "numClassCounts") {
            if (!sameCounts(declaredQuality[field], sourceQuality[field])) throw new Error("Imported NUM bytes do not match manifest class histogram for tile " + expected.tile + ".");
          } else if (declaredQuality[field] !== sourceQuality[field]) {
            throw new Error("Imported HGT/NUM bytes do not match manifest " + field + " for tile " + expected.tile + ".");
          }
        });
        ["srtmValidElevationFractionOfWholeTile", "srtmValidElevationFractionWithinNum1To23"].forEach(function (field) {
          var declared = declaredQuality[field], actualValue = sourceQuality[field];
          if (declared === null && actualValue === null) return;
          if (!Number.isFinite(declared) || !Number.isFinite(actualValue) || Math.abs(declared - actualValue) > 1e-12) {
            throw new Error("Imported HGT/NUM bytes do not match manifest " + field + " for tile " + expected.tile + ".");
          }
        });
      }
      seen.set(name, actual);
    });
    var tileKeys = Array.from(new Set(files.map(function (f) { return tileByName.get(String(f.file).split(/[\\/]/).pop().toLowerCase()); })));
    tileKeys.forEach(function (key) {
      var record = manifest.tiles.find(function (t) { return t.tile.toLowerCase() === key; });
      var hgtName = record.sourceFiles.hgt.name.split(/[\\/]/).pop().toLowerCase();
      var numName = record.sourceFiles.num.name.split(/[\\/]/).pop().toLowerCase();
      if (!seen.has(hgtName) || !seen.has(numName)) throw new Error("Tile " + key + " must be imported as a complete HGT/NUM pair.");
      verifiedTiles.push(key);
    });
    if (!verifiedTiles.length) return fail("No complete HGT/NUM source pair was verified.");
    return { ok: true, reason: null, verifiedTiles: verifiedTiles.sort() };
    } catch (e) { return fail(e && e.message ? e.message : String(e)); }
  }

  /* ------------------------------------------------------------ sites CSV */
  function splitCsv(line) { var out = [], cur = "", q = false; for (var i = 0; i < line.length; i++) { var c = line[i]; if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; } else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c; } out.push(cur); return out.map(function (x) { return x.trim(); }); }
  function parseSitesCsv(text) {
    var errors = [], warnings = [], sites = [], seen = {}; text = String(text || "").replace(/^\uFEFF/, ""); var lines = text.split(/\r?\n/).filter(function (l) { return l.trim() !== ""; });
    if (!lines.length) return { sites: sites, errors: ["The file is empty."], warnings: warnings };
    var head = splitCsv(lines[0]).map(function (h) { return h.toLowerCase().replace(/[^a-z0-9_]/g, ""); }), col = function () { for (var k = 0; k < arguments.length; k++) { var i = head.indexOf(arguments[k]); if (i >= 0) return i; } return -1; };
    var ci = { id: col("id", "siteid", "site", "name"), name: col("name", "sitename", "site"), lat: col("lat", "latitude"), lon: col("lon", "lng", "long", "longitude"), rad: col("radius_km", "radiuskm", "radius", "footprint_km", "footprintkm") };
    if (ci.lat < 0 || ci.lon < 0) return { sites: sites, errors: ["Header must include latitude and longitude columns (lat/latitude and lon/lng/longitude)."], warnings: warnings };
    for (var r = 1; r < lines.length; r++) {
      var p = splitCsv(lines[r]), at = "Row " + (r + 1) + ": ", lat = p[ci.lat] === "" || p[ci.lat] === undefined ? NaN : Number(p[ci.lat]), lon = p[ci.lon] === "" || p[ci.lon] === undefined ? NaN : Number(p[ci.lon]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) { errors.push(at + "latitude or longitude is missing or not a number."); continue; } if (lat < -90 || lat > 90 || lon < -180 || lon > 180) { errors.push(at + "coordinates out of range (latitude -90 to 90, longitude -180 to 180)."); continue; }
      var rad = ci.rad >= 0 && p[ci.rad] !== "" && p[ci.rad] !== undefined ? Number(p[ci.rad]) : 1; if (!Number.isFinite(rad) || rad <= 0 || rad > 25) { errors.push(at + "radius_km must be a number above 0 and at most 25."); continue; }
      var id = (ci.id >= 0 && p[ci.id]) || "site" + r; if (seen[id]) { errors.push(at + 'duplicate site id "' + id + '".'); continue; } seen[id] = true;
      if (lat > 60 || lat < -56) warnings.push(at + id + " lies outside the NASADEM coverage (60 N to 56 S); it can only be analysed if a tile for it is imported, which NASADEM does not provide.");
      sites.push({ id: id, name: (ci.name >= 0 && p[ci.name]) || id, lat: lat, lon: lon, radiusKm: rad, radiusDefaulted: !(ci.rad >= 0 && p[ci.rad] !== "" && p[ci.rad] !== undefined) });
    }
    return { sites: sites, errors: errors, warnings: warnings };
  }

  /* ------------------------------------------------------------ sampling */
  function makeSampler(tiles) {
    var map = {}; tiles.forEach(function (t) { map[t.lat0 + "," + t.lon0] = t; });
    return function (gi, gj) {   // gi: row index from the south pole in 1" steps, gj: from the antimeridian; returns {v, num} | undefined when no tile is loaded
      var la = Math.floor(gi / 3600), lo = Math.floor(gj / 3600), opts = [[la, lo]]; if (gi % 3600 === 0) opts.push([la - 1, lo]); if (gj % 3600 === 0) opts.push([la, lo - 1]); if (gi % 3600 === 0 && gj % 3600 === 0) opts.push([la - 1, lo - 1]);
      for (var k = 0; k < opts.length; k++) { var t = map[opts[k][0] + "," + opts[k][1]]; if (!t) continue; var r = 3600 - (gi - opts[k][0] * 3600), c = gj - opts[k][1] * 3600; if (r < 0 || r > 3600 || c < 0 || c > 3600) continue; var v = t.z[r * N + c]; return { v: v === VOID ? null : v, num: t.num ? t.num[r * N + c] : null }; }
      return undefined;
    };
  }
  function percentile(sorted, p) { if (!sorted.length) return null; var i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo); }
  function quantileDistribution(sorted) {
    if (!sorted.length) return null;
    var probabilities = [];
    for (var i = 0; i <= 20; i++) probabilities.push(i / 20);
    return { sampleCount: sorted.length, probabilities: probabilities,
      values: probabilities.map(function (p) { return percentile(sorted, p); }) };
  }
  /* ---- generic grid analysis: NASADEM tiles and user-imported planetary ASCII grids share one implementation ---- */
  function nasademGrid(tiles) { return { stepDeg: 1 / 3600, sampler: makeSampler(tiles), locate: function (lat, lon) { return { gi: Math.round(lat * 3600), gj: Math.round(lon * 3600) }; }, centerOf: function (gi, gj) { return { lat: gi / 3600, lon: gj / 3600 }; }, cellSize: cellSizeM, hasNum: tiles.length > 0 && tiles.every(function (t) { return !!t.num; }), qualityClassType: "NASADEM_NUM",
    names: tiles.map(function (t) { return t.name; }), noData: function (site) { return "No imported tile covers this site. Import the NASADEM_HGT tile " + tileName(site.lat, site.lon) + "."; }, prov: function (site, opts, now) { return provenance(site, tiles, tiles.map(function (t) { return t.name; }), opts, now); } }; }
  function analyseSite(site, tiles, opts) { return analyseGrid(site, nasademGrid(tiles), opts); }
  function analyseGrid(site, G, opts) {
    opts = opts || {};
    var minCov = opts.minCoverage === undefined ? 0.9 : opts.minCoverage, now = opts.now || null;
    var get = G.sampler, R = site.radiusKm * 1000, cs = G.cellSize(site.lat);
    var requestedBaselineM = Number.isFinite(opts.baselineM) && opts.baselineM > 0 ? opts.baselineM : null;
    var legacyStride = Math.max(1, Math.round(opts.stride || 1));
    var strideX = requestedBaselineM ? Math.max(1, Math.round(requestedBaselineM / cs.dx)) : legacyStride;
    var strideY = requestedBaselineM ? Math.max(1, Math.round(requestedBaselineM / cs.dy)) : legacyStride;
    var res = { site: site, status: "ok", reasons: [], coverage: null, direct: null, calculated: null, provenance: null,
      stride: strideX === strideY ? strideX : null, strideX: strideX, strideY: strideY, requestedBaselineM: requestedBaselineM };
    function attachScaleMetadata(prov) {
      var bx = cs.dx * strideX, by = cs.dy * strideY;
      prov.nativeCellSizeM = G.nativeCellSizeM || { x: Math.round(cs.dx * 10) / 10, y: Math.round(cs.dy * 10) / 10, mean: Math.round((cs.dx + cs.dy) / 2 * 10) / 10 };
      prov.footprintRadiusM = Math.round(site.radiusKm * 1000 * 100) / 100;
      prov.outputSampleSpacingM = G.outputSampleSpacingM || { x: prov.nativeCellSizeM.x, y: prov.nativeCellSizeM.y };
      if (G.resampling) prov.resampling = G.resampling;
      prov.slopeBaselineCellsX = strideX;
      prov.slopeBaselineCellsY = strideY;
      prov.slopeBaselineXM = Math.round(bx * 10) / 10;
      prov.slopeBaselineYM = Math.round(by * 10) / 10;
      prov.slopeBaselineM = Math.round((bx + by) / 2 * 10) / 10;
      prov.requestedSlopeBaselineM = requestedBaselineM;
      prov.slopeBaselineCells = strideX === strideY ? strideX : null;
      prov.processing += " Derivative stencil: " + strideX + " column cell(s) (" + prov.slopeBaselineXM + " m east-west at the site latitude) by " +
        strideY + " row cell(s) (" + prov.slopeBaselineYM + " m north-south); output sample spacing is " +
        prov.outputSampleSpacingM.x + " m east-west by " + prov.outputSampleSpacingM.y + " m north-south.";
      if (G.resampling) prov.processing += " Elevations were first area-aggregated to the common metric output grid using the stated source-coverage threshold.";
    }
    var loc = G.locate(site.lat, site.lon), gi0 = loc.gi, gj0 = loc.gj, c0 = get(gi0, gj0);
    if (c0 === undefined) { res.status = "no_data"; res.reasons.push(G.noData(site)); res.provenance = G.prov(site, opts, now); attachScaleMetadata(res.provenance); return res; }
    var ry = Math.ceil(R / cs.dy) + 1, rx = Math.ceil(R / cs.dx) + 1, expected = 0, valid = 0, voids = 0, missing = 0, interp = 0, numErrors = 0, withNum = 0, numClasses = {}, zs = [], cells = [], sourceCoverageSamples = [];
    for (var i = -ry; i <= ry; i++) for (var j = -rx; j <= rx; j++) {
      if (Math.hypot(i * cs.dy, j * cs.dx) > R) continue; expected++; var s = get(gi0 + i, gj0 + j);
      if (s === undefined) { missing++; continue; } if (s.v === null) { voids++; continue; } valid++; zs.push(s.v); cells.push([i, j]); if (Number.isFinite(s.sourceCoverage)) sourceCoverageSamples.push(s.sourceCoverage); if (s.numCounts) { Object.keys(s.numCounts).forEach(function (numKey) { var count = s.numCounts[numKey]; withNum += count; numClasses[numKey] = (numClasses[numKey] || 0) + count; if (numKey === '250' || numKey === '251') interp += count; if (numKey === '255') numErrors += count; }); }
      else if (s.num !== null) { withNum++; var numKey = String(s.num); numClasses[numKey] = (numClasses[numKey] || 0) + 1; if (s.num === 250 || s.num === 251) interp++; if (s.num === 255) numErrors++; }
    }
    var slopes = [], tris = [];
    for (var q = 0; q < cells.length; q++) {
      var ci = cells[q][0], cj = cells[q][1], z = [], ok = true;
      for (var di = -1; di <= 1 && ok; di++) for (var dj = -1; dj <= 1; dj++) { var t = get(gi0 + ci + di * strideY, gj0 + cj + dj * strideX); if (t === undefined || t.v === null) { ok = false; break; } z.push(t.v); }
      if (!ok) continue; var m = G.cellSize(site.lat + ci * G.stepDeg), dx = m.dx * strideX, dy = m.dy * strideY, dzdx = ((z[2] + 2 * z[5] + z[8]) - (z[0] + 2 * z[3] + z[6])) / (8 * dx), dzdy = ((z[0] + 2 * z[1] + z[2]) - (z[6] + 2 * z[7] + z[8])) / (8 * dy);   /* z[0] is the north-west neighbour: row index grows to the north */
      slopes.push(Math.atan(Math.hypot(dzdx, dzdy)) / D2R); var ss = 0; for (var n = 0; n < 9; n++) if (n !== 4) ss += (z[n] - z[4]) * (z[n] - z[4]); tris.push(Math.sqrt(ss));
    }
    var frac = expected ? valid / expected : 0, center = G.centerOf(gi0, gj0); res.coverage = { expected: expected, valid: valid, voidCells: voids, missingTileCells: missing, fraction: frac, slopeCells: slopes.length, slopeFraction: expected ? slopes.length / expected : 0, interpolatedFraction: withNum > numErrors ? interp / (withNum - numErrors) : null, numErrorCells: numErrors, numErrorFraction: withNum ? numErrors / withNum : null, numClassCounts: numClasses, minRequired: minCov,
      meanSourceCellCoverage: sourceCoverageSamples.length ? sourceCoverageSamples.reduce(function (a, b) { return a + b; }, 0) / sourceCoverageSamples.length : null,
      minSourceCellCoverage: sourceCoverageSamples.length ? Math.min.apply(null, sourceCoverageSamples) : null, resampledOutputCells: sourceCoverageSamples.length,
      numClassCountSemantics: G.resampling ? "Contributing source-cell overlaps within valid output bins; a source pixel crossing bin boundaries can contribute to multiple bins." : "Native source-pixel class counts." };
    res.provenance = G.prov(site, opts, now); attachScaleMetadata(res.provenance);
    if (c0.v === null) res.reasons.push("The sample nearest the site centre is a void (no value); no centre elevation is reported.");
    if (numErrors > 0) res.reasons.push("The NASADEM NUM layer marks " + numErrors + " sampled cell(s) as ERROR (255). Their DEM values are retained as supplied, but the NUM quality flag is reported separately and is not counted as interpolation.");
    if (frac < minCov) { res.status = "insufficient_coverage"; res.reasons.push("Only " + Math.round(frac * 100) + "% of the footprint has valid elevation (voids " + voids + ", cells outside the imported data " + missing + "); at least " + Math.round(minCov * 100) + "% is required, so no footprint metric is reported."); if (c0.v !== null) res.direct = { center_elevation_m: c0.v, center_sample: center }; return res; }
    zs.sort(function (a, b) { return a - b; }); var mean = zs.reduce(function (s, v) { return s + v; }, 0) / zs.length, sd = zs.length > 1 ? Math.sqrt(zs.reduce(function (s, v) { return s + (v - mean) * (v - mean); }, 0) / (zs.length - 1)) : null;
    res.direct = c0.v === null || G.resampling ? null : { center_elevation_m: c0.v, center_sample: center };
    var calc = { mean_elevation_m: mean, min_elevation_m: zs[0], max_elevation_m: zs[zs.length - 1], elevation_range_m: zs[zs.length - 1] - zs[0], elevation_sd_m: sd, mean_slope_deg: null, max_slope_deg: null, slope_sd_deg: null, slope_p90_deg: null, mean_tri_m: null, tri_sd_m: null, distributions: { elevation_m: quantileDistribution(zs), slope_deg: null, tri_m: null } };
    var sdOf = function (a, mu) { return a.length > 1 ? Math.sqrt(a.reduce(function (s, v) { return s + (v - mu) * (v - mu); }, 0) / (a.length - 1)) : null; };
    if (slopes.length >= 9 && slopes.length / expected >= minCov * 0.8) { slopes.sort(function (a, b) { return a - b; }); var sm = slopes.reduce(function (s, v) { return s + v; }, 0) / slopes.length, tm = tris.reduce(function (s, v) { return s + v; }, 0) / tris.length; calc.mean_slope_deg = sm; calc.max_slope_deg = slopes[slopes.length - 1]; calc.slope_sd_deg = sdOf(slopes, sm); calc.slope_p90_deg = percentile(slopes, 0.9); calc.mean_tri_m = tm; calc.tri_sd_m = sdOf(tris, tm); calc.distributions.slope_deg = quantileDistribution(slopes); calc.distributions.tri_m = quantileDistribution(tris); }
    else res.reasons.push("Too few cells have a complete 3 x 3 neighbourhood for slope and roughness (" + slopes.length + "); those metrics are not reported.");
    res.calculated = calc; return res;
  }
  /* ---- planetary grids: user-imported ESRI ASCII grids (geographic degrees). MOLA (Mars) and LOLA (Moon) loaders are NOT shipped; this is the import interface. ---- */
  var RADII = { Mars: 3389500, Moon: 1737400, Earth: 6371008.8 };
  function parseAscGrid(text, meta) {
    meta = meta || {}; var lines = String(text || "").split(/\r?\n/), h = {}, i = 0; for (; i < lines.length; i++) { var m = /^\s*([A-Za-z_]+)\s+(\S+)\s*$/.exec(lines[i]); if (!m || !/^(ncols|nrows|xllcorner|xllcenter|yllcorner|yllcenter|cellsize|nodata_value)$/i.test(m[1])) break; h[m[1].toLowerCase()] = Number(m[2]); }
    var need = ["ncols", "nrows", "cellsize"]; for (var q = 0; q < need.length; q++) if (!Number.isFinite(h[need[q]]) || h[need[q]] <= 0) return { ok: false, error: "The header must give ncols, nrows and cellsize (ESRI ASCII grid). Missing or invalid: " + need[q] + "." };
    var half = h.cellsize / 2, xll = Number.isFinite(h.xllcorner) ? h.xllcorner : Number.isFinite(h.xllcenter) ? h.xllcenter - half : NaN, yll = Number.isFinite(h.yllcorner) ? h.yllcorner : Number.isFinite(h.yllcenter) ? h.yllcenter - half : NaN;
    if (!Number.isFinite(xll) || !Number.isFinite(yll)) return { ok: false, error: "The header must give xllcorner/xllcenter and yllcorner/yllcenter." }; if (h.ncols * h.nrows > 40e6) return { ok: false, error: "The grid is larger than 40 million cells." };
    if (yll < -90.001 || yll + h.nrows * h.cellsize > 90.001 || xll < -360.001 || xll + h.ncols * h.cellsize > 360.001) return { ok: false, error: "The grid does not look like geographic degrees (latitude -90 to 90, longitude -360 to 360). Projected grids are not supported: reproject to geographic coordinates first." };
    var nod = Number.isFinite(h.nodata_value) ? h.nodata_value : -9999, z = new Float32Array(h.ncols * h.nrows), n = 0, body = lines.slice(i).join(" ").split(/\s+/);
    for (var t = 0; t < body.length; t++) { if (body[t] === "") continue; if (n >= z.length) return { ok: false, error: "More values than ncols x nrows." }; var v = Number(body[t]); if (!Number.isFinite(v)) return { ok: false, error: "Value " + (n + 1) + " is not a number." }; z[n++] = v; }
    if (n !== z.length) return { ok: false, error: "Expected " + z.length + " values, found " + n + "." };
    return { ok: true, grid: { ncols: h.ncols, nrows: h.nrows, xll: xll, yll: yll, cs: h.cellsize, nodata: nod, z: z, meta: meta } };
  }
  function planetGrid(g, meta) {
    meta = meta || g.meta || {};
    if (meta.body !== "Mars" && meta.body !== "Moon") throw new Error("Planetary grid body must be explicitly identified as Mars or Moon.");
    if (!Number.isFinite(meta.radiusM) || meta.radiusM <= 0) throw new Error("A product-specific body reference radius in metres is required; no default radius is assumed.");
    if (meta.latitudeType !== "planetocentric") throw new Error("Only explicitly identified planetocentric latitude grids are supported; planetographic/unknown latitude is not silently converted.");
    if (meta.longitudeDirection !== "east") throw new Error("Only explicitly identified east-positive longitude grids are supported.");
    if (meta.valueUnit !== "m") throw new Error("Grid elevations must already be converted to metres; raw digital numbers and unknown units are rejected.");
    if (!meta.coordinateSystem || !meta.verticalDatum) throw new Error("Coordinate-system and vertical-datum metadata are required.");
    if (!meta.datasetId || !meta.version || !(meta.sourceUrl || meta.doi)) throw new Error("Dataset identifier, product version and a source URL or DOI are required.");
    var R = meta.radiusM;
    var periodicLongitude = Math.abs(g.ncols * g.cs - 360) < 1e-7;
    var G = { stepDeg: g.cs, sampler: function (gi, gj) {
      if (gi < 0 || gi >= g.nrows) return undefined;
      if (periodicLongitude) gj = ((gj % g.ncols) + g.ncols) % g.ncols;
      if (gj < 0 || gj >= g.ncols) return undefined;
      var v = g.z[(g.nrows - 1 - gi) * g.ncols + gj]; return { v: v === g.nodata ? null : v, num: null };
    },
      locate: function (lat, lon) { var L = lon; if (g.xll >= 0 && L < 0) L += 360; if (g.xll + g.ncols * g.cs <= 0 && L > 0) L -= 360; return { gi: Math.floor((lat - g.yll) / g.cs), gj: Math.floor((L - g.xll) / g.cs) }; }, centerOf: function (gi, gj) { return { lat: g.yll + (gi + 0.5) * g.cs, lon: g.xll + (gj + 0.5) * g.cs }; },
      cellSize: function (latDeg) { return { dy: R * g.cs * D2R, dx: Math.max(1e-6, R * Math.cos(latDeg * D2R) * g.cs * D2R) }; }, hasNum: false, names: [meta.fileName || "grid"], noData: function () { return "The imported grid does not cover this site."; },
      prov: function (site, opts, now) {
        var manifest = meta.manifest || null;
        var countMask = manifest && manifest.countMask ? manifest.countMask : null;
        var sourceFiles = manifest && Array.isArray(manifest.sourceFiles) ? manifest.sourceFiles.slice() : [];
        var manifestLimitations = manifest && Array.isArray(manifest.limitations) ? manifest.limitations.slice() : [];
        var measurementUncertainty = manifest && manifest.measurementUncertainty ? manifest.measurementUncertainty : null;
        var limitations = ["The grid, its origin, units, coordinate frame and processing are supplied by the user; the application does not independently verify the source files.", "Only geographic equirectangular grids are supported by this importer; projected and polar stereographic grids are rejected.", "Slope and ruggedness are scale-dependent; native cell spacing and the physical derivative baseline are recorded separately.", "Spherical radius approximation for cell size.", "Absolute elevations are relative to a body-specific datum and must not be compared between bodies."].concat(manifestLimitations);
        if (measurementUncertainty && measurementUncertainty.status === "not_provided" && measurementUncertainty.reason) {
          limitations.push(measurementUncertainty.reason);
        }
        var processing = "Same Horn-style terrain method as the NASADEM path, with cell size from the product-specific spherical body radius. Voids (nodata) and cells outside the grid are excluded and counted, never replaced by zero.";
        if (countMask) processing += " Source quality mask: " + countMask.countProductId + ", minimum observations per bin " + countMask.minimumObservationsPerBin + ", valid fraction " + countMask.validFraction + ".";
        else processing += " No source observation-count/quality-mask manifest was supplied; raster values may include interpolated cells.";
        return { dataset: meta.dataset || "user-imported grid (name not given)", datasetId: meta.datasetId, body: meta.body, coordinateSystem: meta.coordinateSystem, latitudeType: meta.latitudeType, longitudeDirection: meta.longitudeDirection, valueUnit: meta.valueUnit, radiusM: R, provider: meta.provider || "not stated", version: meta.version || "not stated", doi: meta.doi || null, sourceUrl: meta.sourceUrl || null, spatialResolution: (g.cs * D2R * R).toFixed(0) + " m per cell (cellsize " + g.cs + " degrees, body radius " + R + " m)", crs: "geographic latitude/longitude, body radius " + R + " m (spherical)", verticalDatum: meta.verticalDatum || "not stated", acquisition: meta.acquisition || "not stated", timeStart: meta.timeStart || null, timeEnd: meta.timeEnd || null, importedOn: now, retrieval: "user-imported ESRI ASCII grid" + (meta.fileName ? " (" + meta.fileName + ")" : "") + "; nothing was fetched by this application", tilesUsed: [meta.fileName || "grid"], numLayerLoaded: false, siteCoordinates: { lat: site.lat, lon: site.lon }, footprint: "circle, radius " + site.radiusKm + " km", processing: processing, minCoverage: opts && opts.minCoverage, sourceManifestSchema: manifest && manifest.schema || null, sourceFiles: sourceFiles, countMask: countMask, measurementUncertainty: measurementUncertainty, dataSemantics: manifest && manifest.dataSemantics || null, outputGridChecksum: manifest && manifest.outputGrid && manifest.outputGrid.sha256 || null, limitations: limitations };
      } };
    return G;
  }
  function analysePlanetSite(site, grid, meta, opts) { return analyseGrid(site, planetGrid(grid, meta), opts); }
  function wrapDeltaLon(d) { while (d > 180) d -= 360; while (d < -180) d += 360; return d; }
  /*
   * Resample an elevation grid to a common local metric grid before deriving slope/TRI.
   * Each output cell is an area-weighted mean of source elevation cells, using rectangular
   * overlap in a local tangent plane. This is aggregation of elevations, not nearest-neighbour
   * interpolation. A source-coverage threshold is required to prevent voids/missing tiles
   * from being silently filled.
   */
  function resampleGrid(site, source, opts) {
    opts = opts || {};
    var spacing = opts.outputSpacingM, minSourceCoverage = opts.minSourceCoverage;
    if (!Number.isFinite(spacing) || spacing <= 0) return { ok: false, error: "outputSpacingM must be a positive physical spacing in metres." };
    if (!Number.isFinite(minSourceCoverage) || minSourceCoverage <= 0 || minSourceCoverage > 1) return { ok: false, error: "minSourceCoverage (0, 1] must be explicitly supplied; no source-cell coverage threshold is guessed." };
    var native = source.cellSize(site.lat), maxNative = Math.max(native.dx, native.dy);
    if (source.qualityClassType === "NASADEM_NUM" && !source.hasNum) return { ok: false, error: "Strict NASADEM terrain comparison requires a matching .NUM quality tile for every imported .HGT tile. The NUM layer is needed to exclude water, interpolation, edge-averaged and non-SRTM fill classes." };
    if (spacing < maxNative) return { ok: false, error: "Requested output spacing " + spacing + " m is finer than the source grid's coarsest local cell dimension " + maxNative.toFixed(2) + " m. Upsampling is refused." };
    if (Math.abs(site.lat) >= 85) return { ok: false, error: "The local equirectangular resampler is not supported within 5 degrees of a pole; use a correctly georeferenced polar stereographic DEM." };
    var metresPerDegree = source.stepDeg > 0 ? { x: native.dx / source.stepDeg, y: native.dy / source.stepDeg } : null;
    if (!metresPerDegree || !Number.isFinite(metresPerDegree.x) || !Number.isFinite(metresPerDegree.y) || metresPerDegree.x <= 0 || metresPerDegree.y <= 0) return { ok: false, error: "Source grid does not expose valid local metric cell dimensions." };
    var stepLat = spacing / metresPerDegree.y, stepLon = spacing / metresPerDegree.x, cache = new Map(), targetArea = spacing * spacing, cosLat = Math.cos(site.lat * Math.PI / 180), Rlon = native.dx / (source.stepDeg * Math.PI / 180 * cosLat), Rlat = native.dy / (source.stepDeg * Math.PI / 180);
    var rx = Math.ceil((spacing / 2 + native.dx / 2) / native.dx) + 2, ry = Math.ceil((spacing / 2 + native.dy / 2) / native.dy) + 2;
    function sample(gi, gj) {
      var key = gi + "," + gj;
      if (cache.has(key)) return cache.get(key);
      var lat = site.lat + gi * stepLat, lon = site.lon + gj * stepLon, loc = source.locate(lat, lon);
      var sum = 0, validArea = 0, numCounts = {}, sourceCells = 0;
      for (var di = -ry; di <= ry; di++) for (var dj = -rx; dj <= rx; dj++) {
        var raw = source.sampler(loc.gi + di, loc.gj + dj);
        if (raw === undefined) continue;
        var center = source.centerOf(loc.gi + di, loc.gj + dj);
        if (!center || !Number.isFinite(center.lat) || !Number.isFinite(center.lon)) continue;
        var csize = source.cellSize(center.lat), dx = wrapDeltaLon(center.lon - lon) * Math.PI / 180 * Rlon * cosLat, dy = (center.lat - lat) * Math.PI / 180 * Rlat;
        var ox = Math.max(0, Math.min(spacing / 2, dx + csize.dx / 2) - Math.max(-spacing / 2, dx - csize.dx / 2));
        var oy = Math.max(0, Math.min(spacing / 2, dy + csize.dy / 2) - Math.max(-spacing / 2, dy - csize.dy / 2));
        var area = ox * oy;
        if (area <= 0) continue;
        sourceCells++;
        if (raw.numCounts) Object.keys(raw.numCounts).forEach(function (k) { numCounts[k] = (numCounts[k] || 0) + raw.numCounts[k]; });
        else if (raw.num !== null && raw.num !== undefined) numCounts[String(raw.num)] = (numCounts[String(raw.num)] || 0) + 1;
        if (source.qualityClassType === "NASADEM_NUM" && (raw.num === null || raw.num === undefined || raw.num < 1 || raw.num > 23)) continue;
        if (raw.v !== null && raw.v !== undefined) { sum += raw.v * area; validArea += area; }
      }
      var fraction = Math.min(1, validArea / targetArea);
      var out = sourceCells === 0 ? undefined : { v: fraction >= minSourceCoverage && validArea > 0 ? sum / validArea : null, num: null, numCounts: numCounts, sourceCoverage: fraction, sourceCells: sourceCells };
      cache.set(key, out); return out;
    }
    var target = {
      stepDeg: stepLat,
      sampler: sample,
      locate: function (lat, lon) { return { gi: Math.round((lat - site.lat) / stepLat), gj: Math.round(wrapDeltaLon(lon - site.lon) / stepLon) }; },
      centerOf: function (gi, gj) { return { lat: site.lat + gi * stepLat, lon: wrapDeltaLon(site.lon + gj * stepLon) }; },
      cellSize: function () { return { dx: spacing, dy: spacing }; },
      hasNum: source.hasNum,
      names: source.names,
      nativeCellSizeM: { x: native.dx, y: native.dy, mean: (native.dx + native.dy) / 2 },
      outputSampleSpacingM: { x: spacing, y: spacing },
      resampling: { method: "area-weighted mean of source elevation cells by rectangular overlap in a local tangent plane", outputSpacingM: spacing, minSourceCoverage: minSourceCoverage, qualityPolicy: source.qualityClassType === "NASADEM_NUM" ? "NASADEM_NUM_SRTM_1_23_ONLY" : "product_native_quality_mask", sourceNativeCellSizeM: { x: native.dx, y: native.dy }, sourceGrid: source.names.slice(), caveat: "Local tangent-plane approximation; geographic source cell areas vary with latitude. Source coverage is estimated from overlap area. No vertical datum transformation is performed." },
      noData: function () { return "The source grid does not cover the requested resampled output cell."; },
      prov: function (s, o, now) { var p = source.prov(s, o, now); p.resampling = target.resampling; if (source.qualityClassType === "NASADEM_NUM") p.processing += " Strict NASADEM source-quality mask: only NUM classes 1–23 (SRTM source cells) are used in elevation aggregation. Water (0), PRISM/GDEM/NED fill classes, interpolation (250), quad-edge averaging (251), ERROR (255), and cells with missing NUM are excluded; the contributing class histogram is retained in coverage."; return p; }
    };
    return { ok: true, grid: target };
  }
  function analyseSiteAtScale(site, tiles, opts) {
    opts = opts || {}; var source = nasademGrid(tiles), r = resampleGrid(site, source, opts);
    if (!r.ok) return { site: site, status: r.error.indexOf("NUM quality tile") !== -1 ? "quality_mask_missing" : "incompatible_resolution", reasons: [r.error], coverage: null, direct: null, calculated: null, provenance: source.prov(site, opts, opts.now || null) };
    return analyseGrid(site, r.grid, opts);
  }
  function analysePlanetSiteAtScale(site, grid, meta, opts) {
    opts = opts || {}; var source;
    try { source = planetGrid(grid, meta); } catch (e) { return { site: site, status: "invalid_source_grid", reasons: [e.message], coverage: null, direct: null, calculated: null, provenance: null }; }
    var r = resampleGrid(site, source, opts);
    if (!r.ok) return { site: site, status: "incompatible_resolution", reasons: [r.error], coverage: null, direct: null, calculated: null, provenance: source.prov(site, opts, opts.now || null) };
    return analyseGrid(site, r.grid, opts);
  }

  function tileName(lat, lon) { var la = Math.floor(lat), lo = Math.floor(lon); return (la < 0 ? "s" : "n") + String(Math.abs(la)).padStart(2, "0") + (lo < 0 ? "w" : "e") + String(Math.abs(lo)).padStart(3, "0"); }
  function provenance(site, tiles, used, opts, now) {
    var usedTiles = tiles.filter(function (t) { return used.indexOf(t.name) !== -1; });
    var verifiedTiles = usedTiles.filter(function (t) { return t.sourceManifest && t.sourceManifest.schema === "paradigm-shift.nasadem-source-manifest" && Array.isArray(t.sourceFiles) && t.sourceFiles.length === 2 && t.sourceFiles.every(function (f) { return f.manifestVerified === true; }); });
    var manifestConsistent = verifiedTiles.length === usedTiles.length && verifiedTiles.length > 0 && verifiedTiles.every(function (t) { return t.sourceManifest.sha256 === verifiedTiles[0].sourceManifest.sha256; });
    return { dataset: DATASET.name, datasetId: "NASADEM-HGT-V001", body: "Earth", coordinateSystem: "WGS84 geographic latitude/longitude (SRTM HGT convention)", provider: DATASET.provider, version: DATASET.version, doi: DATASET.doi, sourceUrl: DATASET.sourceUrl, spatialResolution: DATASET.resolution, crs: DATASET.crs, verticalDatum: DATASET.verticalDatum, acquisition: DATASET.acquisition, timeStart: "2000-02-11", timeEnd: "2000-02-21", importedOn: now,
      retrieval: "user-imported file(s); nothing was fetched by this application", tilesUsed: used, numLayerLoaded: tiles.length > 0 && tiles.every(function (t) { return !!t.num; }), sourceFiles: usedTiles.reduce(function (all, t) { return all.concat(t.sourceFiles || []); }, []), sourceManifestSchema: manifestConsistent ? verifiedTiles[0].sourceManifest.schema : null, sourceManifestSha256: manifestConsistent ? verifiedTiles[0].sourceManifest.sha256 : null, siteCoordinates: { lat: site.lat, lon: site.lon }, footprint: "circle, radius " + site.radiusKm + " km" + (site.radiusDefaulted ? " (default; the file gave none)" : ""),
      processing: "Nearest 1-arc-second NASADEM_HGT raster value at the site centre; this is a value in a processed DEM product, not an in-situ observation. Footprint metrics: statistics over valid sample centres inside the footprint. Slope: Horn (1981) 3 x 3 finite differences with ellipsoidal ground spacing at each row; slope is calculated at every native grid sample using the configured physical derivative baseline. The Riley-style ruggedness index uses the same scale-specific 8-neighbour stencil. Voids (-32768) and cells in tiles that are not loaded are excluded and counted, never replaced by zero.",
      minCoverage: opts && opts.minCoverage === undefined ? 0.9 : opts && opts.minCoverage, limitations: DATASET.limitations };
  }

  /* ------------------------------------------------------------ metrics -> data-core observations and targets -> mission profile */
  var METRICS = { center_elevation_m: { feature: "elevation", unit: "m", kind: "dataset value", label: "Elevation at the site centre" }, mean_elevation_m: { feature: "elevation_mean", unit: "m", kind: "calculated", label: "Mean elevation in the footprint" }, elevation_range_m: { feature: "elevation_range", unit: "m", kind: "calculated", label: "Elevation range in the footprint" },
    mean_slope_deg: { feature: "slope", unit: "deg", kind: "calculated", label: "Mean slope" }, slope_sd_deg: { feature: "slope_variability", unit: "deg", kind: "calculated", label: "Slope variability (standard deviation)" }, mean_tri_m: { feature: "terrain_ruggedness_index", unit: "m", kind: "calculated", label: "Terrain ruggedness index (Riley, 8 neighbours)" } };
  function registerFeatures(Core) {
    var def = function (d, u, lo) { return { description: d, canonicalUnit: u, units: (function () { var o = {}; o[u] = { factor: 1, offset: 0, linear: true, rule: "identity" }; return o; })(), range: [lo, Infinity], incompatibleUnits: {} }; };
    if (!Core.FEATURE_DEFS.elevation_mean) Core.FEATURE_DEFS.elevation_mean = def("Mean elevation within a site footprint (calculated)", "m", -1000);
    if (!Core.FEATURE_DEFS.elevation_range) Core.FEATURE_DEFS.elevation_range = def("Elevation range (max minus min) within a footprint (calculated)", "m", 0);
    if (!Core.FEATURE_DEFS.terrain_ruggedness_index) Core.FEATURE_DEFS.terrain_ruggedness_index = def("Riley-style terrain ruggedness: root of summed squared elevation differences to 8 neighbours at a stated physical stencil baseline; scale-specific and not directly comparable across baselines", "m", 0);
    if (!Core.FEATURE_DEFS.slope_variability) Core.FEATURE_DEFS.slope_variability = def("Standard deviation of slope within a footprint (calculated)", "deg", 0);
  }
  function observationsFor(res, now) {
    var out = [], site = res.site, p = res.provenance; if (!p) return out;
    var sourceId = String(p.datasetId || p.doi || "USER-IMPORTED-GRID").replace(/[^A-Za-z0-9._:\\-]/g, "_").slice(0, 60);
    var siteId = String(site.id || "site").replace(/[^A-Za-z0-9._:\\-]/g, "_").slice(0, 55);
    var body = p.body || "Earth";
    var terrainScaleKeys = ["mean_slope_deg", "slope_sd_deg", "mean_tri_m"];
    var base = function (key, value) {
      var metric = METRICS[key], isTerrainScale = terrainScaleKeys.indexOf(key) !== -1;
      var resolution = isTerrainScale ? p.slopeBaselineM : (key === "center_elevation_m" ? p.nativeCellSizeM && p.nativeCellSizeM.mean : p.outputSampleSpacingM && (p.outputSampleSpacingM.x + p.outputSampleSpacingM.y) / 2);
      var method;
      if (key === "center_elevation_m") method = "nearest raster-cell value from " + p.dataset + "; this is a value in a processed DEM product, not an in-situ point observation";
      else if (key === "mean_slope_deg" || key === "slope_sd_deg") method = "Horn 3x3 slope statistics from " + p.dataset + "; derivative baseline " + p.slopeBaselineXM + " m east-west by " + p.slopeBaselineYM + " m north-south; common output sampling " + (p.outputSampleSpacingM && p.outputSampleSpacingM.x) + " m east-west by " + (p.outputSampleSpacingM && p.outputSampleSpacingM.y) + " m north-south";
      else if (key === "mean_tri_m") method = "Riley-style 8-neighbour terrain ruggedness at a scale-specific stencil: " + p.slopeBaselineXM + " m east-west by " + p.slopeBaselineYM + " m north-south; common output sampling " + (p.outputSampleSpacingM && p.outputSampleSpacingM.x) + " m east-west by " + (p.outputSampleSpacingM && p.outputSampleSpacingM.y) + " m north-south; source " + p.dataset;
      else method = metric.label + " calculated from " + p.dataset + " samples over " + p.footprint + "; output sampling " + (p.outputSampleSpacingM && p.outputSampleSpacingM.x) + " m east-west by " + (p.outputSampleSpacingM && p.outputSampleSpacingM.y) + " m north-south";
      var observation = {
        id: sourceId + "." + siteId + "." + metric.feature,
        body: body,
        location: { latitude: site.lat, longitude: site.lon, coordinateSystem: p.coordinateSystem || undefined, latitudeType: p.latitudeType || undefined, longitudeDirection: p.longitudeDirection || undefined },
        feature: metric.feature,
        measurement: { value: value, unit: metric.unit, method: method },
        dataStatus: "derived",
        provenance: { sourceName: p.dataset, datasetId: sourceId, sourceUrl: p.sourceUrl || undefined, doi: p.doi || undefined, verticalDatum: p.verticalDatum || undefined, numLayerLoaded: p.numLayerLoaded === true, countMask: p.countMask || undefined, measurementUncertainty: p.measurementUncertainty || undefined, resampling: p.resampling || undefined, minCoverage: p.minCoverage, sourceManifestSchema: p.sourceManifestSchema || undefined, sourceManifestSha256: p.sourceManifestSha256 || undefined, sourceFiles: p.sourceFiles || [], accessedAt: now || p.importedOn || undefined, sourceManifestSchema: p.sourceManifestSchema || undefined, dataSemantics: p.dataSemantics || undefined, outputGridChecksum: p.outputGridChecksum || undefined },
        processingHistory: [
          { step: "import", description: "user-imported raster/grid: " + ((p.tilesUsed || []).join(", ") || p.dataset) },
          { step: "sample", description: "site " + site.lat + ", " + site.lon + "; footprint " + p.footprint },
          ...(p.countMask ? [{ step: "quality-mask", description: p.countMask.countProductId + "; minimum observations per bin " + p.countMask.minimumObservationsPerBin + "; valid fraction " + p.countMask.validFraction + "; source checksums are in provenance.sourceFiles." }] : []),
          { step: "derive", description: p.processing }
        ],
        limitations: (p.limitations || []).slice()
      };
      if (Number.isFinite(resolution) && resolution > 0) observation.spatialResolution = { value: resolution, unit: "m", axisValues: isTerrainScale ? { x: p.slopeBaselineXM, y: p.slopeBaselineYM } : (key === "center_elevation_m" ? { x: p.nativeCellSizeM.x, y: p.nativeCellSizeM.y } : { x: p.outputSampleSpacingM.x, y: p.outputSampleSpacingM.y }) };
      if (p.timeStart && p.timeEnd) observation.time = { start: p.timeStart, end: p.timeEnd };
      return observation;
    };
    if (res.direct && res.direct.center_elevation_m !== undefined && res.direct.center_elevation_m !== null) out.push(base("center_elevation_m", res.direct.center_elevation_m));
    if (res.calculated) ["mean_elevation_m", "elevation_range_m", "mean_slope_deg", "slope_sd_deg", "mean_tri_m"].forEach(function (key) {
      if (res.calculated[key] !== null && res.calculated[key] !== undefined) out.push(base(key, res.calculated[key]));
    });
    return out;
  }
  function buildProfile(targets) {
    var feats = targets.map(function (t) { var m = METRICS[t.metric]; var c = { method: t.method, unit: m.unit, tolerance: { value: t.tolerance, unit: m.unit, basis: "researcher_supplied" } }; if (t.method === "target_interval") c.interval = [t.lo, t.hi]; else c.target = t.target; return { feature: m.feature, role: t.required === false ? "optional" : "required", weight: t.weight || 1, weightRationale: "weight supplied by the researcher", comparison: c, targetStatus: "researcher_supplied", targetSource: { name: "targets supplied by the user", url: null }, whyItMatters: "User-defined requirement.", caveat: "Terrain similarity is not a probability and does not show that the whole environment is reproduced." }; });
    return { profileId: "user-terrain-targets", version: "1", status: "researcher_supplied", body: "Earth", title: "User-supplied terrain requirements", missionContext: "Targets typed in by the user.", researchQuestion: "How close is each site's measured terrain to the stated requirements?", intendedApplication: "Terrain screening only.", features: feats, hardConstraints: [], minimumEvidence: { minWeightedCoverage: 0.5, minScoredFeatures: 1, requireAllRequired: true }, missingDataPolicy: { policy: "not_scored_report_coverage", description: "A metric without data is not scored (never zero)." }, caveats: ["One terrain dataset cannot characterise a planetary analog."], references: [] };
  }

  /* ------------------------------------------------------------ export */
  var COLS = ["site_id", "site_name", "lat", "lon", "footprint_radius_km", "status", "reasons", "center_elevation_m", "mean_elevation_m", "min_elevation_m", "max_elevation_m", "elevation_range_m", "elevation_sd_m", "mean_slope_deg", "max_slope_deg", "slope_sd_deg", "slope_p90_deg", "mean_tri_m", "tri_sd_m", "slope_baseline_m", "cells_expected", "cells_valid", "void_cells", "missing_tile_cells", "coverage_fraction", "slope_cells", "interpolated_fraction", "num_error_cells", "num_error_fraction", "num_class_counts", "dataset", "version", "doi", "source_url", "spatial_resolution", "crs", "vertical_datum", "acquisition", "imported_on", "retrieval", "tiles_used", "processing", "limitations"];
  function csvCell(x) { var s = x === null || x === undefined ? "" : String(x); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function toCSV(results) {
    var rows = [COLS.join(",")]; results.forEach(function (r) { var d = r.direct || {}, c = r.calculated || {}, v = r.coverage || {}, p = r.provenance || {}, f = function (x, n) { return x === null || x === undefined ? "" : Number(x).toFixed(n); };
      rows.push([r.site.id, r.site.name, r.site.lat, r.site.lon, r.site.radiusKm, r.status, r.reasons.join(" | "), f(d.center_elevation_m, 1), f(c.mean_elevation_m, 2), f(c.min_elevation_m, 1), f(c.max_elevation_m, 1), f(c.elevation_range_m, 1), f(c.elevation_sd_m, 2), f(c.mean_slope_deg, 3), f(c.max_slope_deg, 3), f(c.slope_sd_deg, 3), f(c.slope_p90_deg, 3), f(c.mean_tri_m, 3), f(c.tri_sd_m, 3), p.slopeBaselineM, v.expected, v.valid, v.voidCells, v.missingTileCells, f(v.fraction, 4), v.slopeCells, f(v.interpolatedFraction, 4), v.numErrorCells, f(v.numErrorFraction, 4), JSON.stringify(v.numClassCounts || {}), p.dataset, p.version, p.doi, p.sourceUrl, p.spatialResolution, p.crs, p.verticalDatum, p.acquisition, p.importedOn, p.retrieval, (p.tilesUsed || []).join(";"), p.processing, (p.limitations || []).join(" | ")].map(csvCell).join(",")); }); return rows.join("\r\n") + "\r\n";
  }
  function toJSON(results, extra) { return JSON.stringify({ format: "eae-terrain/1", note: "Terrain metrics from user-imported NASADEM_HGT tiles. Metrics labelled dataset_value come straight from the dataset; calculated metrics are computed by this application with the stated method. Null means no value, never zero.", dataset: DATASET, extra: extra || null, sites: results.map(function (r) { return { site: r.site, status: r.status, reasons: r.reasons, coverage: r.coverage, dataset_value: r.direct, calculated: r.calculated, provenance: r.provenance }; }) }, null, 1); }
  function csvTemplate() { return "id,name,lat,lon,radius_km\r\n"; }
  /*
   * Distribution comparison is deliberately separate from site scoring. It returns
   * physical distances only; it does not invent a similarity threshold or probability.
   * Inputs must already share footprint, derivative support and output sampling support.
   */
  function compareTerrainDistributions(a, b, metric, options) {
    options = options || {};
    var key = metric === "slope" ? "slope_deg" : (metric === "ruggedness" ? "tri_m" : null);
    var unit = metric === "slope" ? "deg" : (metric === "ruggedness" ? "m" : null);
    if (!key) return { ok: false, state: "unsupported_metric", reason: "Only slope and Riley-style terrain ruggedness distributions are currently comparable." };
    if (!a || !b || a.status !== "ok" || b.status !== "ok" || !a.calculated || !b.calculated) return { ok: false, state: "invalid_site_result", reason: "Both site analyses must have status ok and calculated metrics." };
    var da = a.calculated.distributions && a.calculated.distributions[key], db = b.calculated.distributions && b.calculated.distributions[key];
    if (!da || !db || !Array.isArray(da.values) || !Array.isArray(db.values) || da.values.length !== 21 || db.values.length !== 21) return { ok: false, state: "distribution_unavailable", reason: "Both sites must contain the full 21-quantile distribution summary for this metric." };
    var pa = a.provenance || {}, pb = b.provenance || {};
    if (!pa.resampling || !pb.resampling || pa.resampling.method !== pb.resampling.method) return { ok: false, state: "incompatible_resampling_method", reason: "Both grids must use the same explicit area-aggregation method before their terrain distributions are compared." };
    if (pa.resampling.minSourceCoverage !== pb.resampling.minSourceCoverage || pa.minCoverage !== pb.minCoverage) return { ok: false, state: "incompatible_coverage_policy", reason: "Both grids must use the same explicit minimum source-cell area coverage and minimum footprint coverage thresholds." };
    function hasVerifiedSourceQuality(p) {
      if (p.body === "Earth") return p.numLayerLoaded === true && p.resampling.qualityPolicy === "NASADEM_NUM_SRTM_1_23_ONLY" && p.sourceManifestSchema === "paradigm-shift.nasadem-source-manifest" && /^[a-f0-9]{64}$/i.test(String(p.sourceManifestSha256 || "")) && Array.isArray(p.sourceFiles) && p.sourceFiles.length > 0 && p.sourceFiles.every(function (f) { return f.manifestVerified === true && typeof f.sha256 === "string" && /^[a-f0-9]{64}$/i.test(f.sha256); });
      var mask = p.countMask, files = p.sourceFiles;
      return !!mask && Number.isFinite(mask.validFraction) && mask.validFraction > 0 &&
        Number.isFinite(mask.minimumObservationsPerBin) && Array.isArray(files) && files.length > 0 &&
        files.every(function (f) { return typeof f.sha256 === "string" && /^[a-f0-9]{64}$/i.test(f.sha256); });
    }
    if (!hasVerifiedSourceQuality(pa) || !hasVerifiedSourceQuality(pb)) return { ok: false, state: "source_quality_unverified", reason: "Cross-world terrain comparison requires a complete NASADEM NUM mask (SRTM source classes only) and a checksum-verified planetary source/count-mask manifest. A DEM without these source-quality controls is not compared." };
    var maxMismatch = Number.isFinite(options.maxRelativeSupportMismatch) && options.maxRelativeSupportMismatch >= 0 ? options.maxRelativeSupportMismatch : 0;
    if (!Number.isFinite(pa.footprintRadiusM) || !Number.isFinite(pb.footprintRadiusM) || pa.footprintRadiusM !== pb.footprintRadiusM) return { ok: false, state: "incompatible_footprint", reason: "Site footprints must have exactly the same physical radius before distribution comparison; no area normalization is inferred.", footprintsM: [pa.footprintRadiusM || null, pb.footprintRadiusM || null] };
    var supportDifferences = [];
    function relativeDifference(x, y) { return Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y), 1e-12); }
    function check(label, x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) { supportDifferences.push({ field: label, state: "unknown" }); return false; }
      var d = relativeDifference(x, y);
      supportDifferences.push({ field: label, a: x, b: y, relativeDifference: d });
      return d <= maxMismatch;
    }
    var compatible = true;
    ["slopeBaselineXM", "slopeBaselineYM"].forEach(function (k) { if (!check(k, pa[k], pb[k])) compatible = false; });
    ["x", "y"].forEach(function (axis) {
      var x = pa.outputSampleSpacingM && pa.outputSampleSpacingM[axis], y = pb.outputSampleSpacingM && pb.outputSampleSpacingM[axis];
      if (!check("outputSampleSpacingM." + axis, x, y)) compatible = false;
    });
    if (!compatible) return { ok: false, state: "incompatible_spatial_support", reason: "Derivative support and output sampling must match within the explicitly supplied relative mismatch limit. No automatic resampling or scale correction is performed.", maxRelativeSupportMismatch: maxMismatch, supportDifferences: supportDifferences };
    var diffs = da.values.map(function (v, i) { return Math.abs(v - db.values[i]); });
    var w1 = 0;
    for (var i = 1; i < diffs.length; i++) w1 += (diffs[i - 1] + diffs[i]) / 2 * (da.probabilities[i] - da.probabilities[i - 1]);
    var medianIndex = 10;
    return { ok: true, state: "comparable_distribution_distance", metric: metric, unit: unit,
      method: "Empirical one-dimensional Wasserstein-1 distance approximated by trapezoidal integration of the absolute difference between 21 equally spaced empirical quantiles.",
      wasserstein1: w1, medianDifference: db.values[medianIndex] - da.values[medianIndex],
      sampleCounts: [da.sampleCount, db.sampleCount], bodies: [pa.body || null, pb.body || null], sourceDatasets: [pa.datasetId || pa.dataset || null, pb.datasetId || pb.dataset || null], footprintRadiusM: pa.footprintRadiusM,
      support: { derivativeBaselineXM: pa.slopeBaselineXM, derivativeBaselineYM: pa.slopeBaselineYM,
        outputSampleSpacingM: pa.outputSampleSpacingM, maxRelativeSupportMismatch: maxMismatch,
        sourceQualityPolicies: [pa.resampling.qualityPolicy, pb.resampling.qualityPolicy], footprintCoverageThresholds: [pa.minCoverage, pb.minCoverage], sourceCellCoverageThresholds: [pa.resampling.minSourceCoverage, pb.resampling.minSourceCoverage], footprintCoverageFractions: [a.coverage && a.coverage.fraction, b.coverage && b.coverage.fraction], meanSourceCellCoverage: [a.coverage && a.coverage.meanSourceCellCoverage, b.coverage && b.coverage.meanSourceCellCoverage] },
      interpretation: "A physical distribution distance, not a 0-1 similarity score, probability, confidence interval or analog validation. Spatial autocorrelation and unequal sample counts are not converted into independent-sample uncertainty." };
  }
  return { validateNasademManifest: validateNasademManifest, summarizeNasademQuality: summarizeNasademQuality, compareTerrainDistributions: compareTerrainDistributions, resampleGrid: resampleGrid, analyseSiteAtScale: analyseSiteAtScale, analysePlanetSiteAtScale: analysePlanetSiteAtScale, RADII: RADII, parseAscGrid: parseAscGrid, planetGrid: planetGrid, analysePlanetSite: analysePlanetSite, analyseGrid: analyseGrid, N: N, VOID: VOID, DATASET: DATASET, ADAPTERS: ADAPTERS, METRICS: METRICS, cellSizeM: cellSizeM, parseTileName: parseTileName, parseHgt: parseHgt, parseNum: parseNum, parseSitesCsv: parseSitesCsv, analyseSite: analyseSite, tileName: tileName, registerFeatures: registerFeatures, observationsFor: observationsFor, buildProfile: buildProfile, toCSV: toCSV, toJSON: toJSON, csvTemplate: csvTemplate, _sampler: makeSampler };
}));
