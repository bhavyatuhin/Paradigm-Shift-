
/*!
 * analog-provenance.js (v1.0.0)
 * Evidence lineage: a provenance graph linking sources, datasets, observations, transformations, matching inputs,
 * score components, report statements and charts; plus stable serialization and SHA-256 hashes for reproducibility.
 *
 * Deterministic: timestamps are only recorded when the caller supplies them (field `at`); nothing reads the clock.
 * Never fabricates citations: citation, DOI and URL fields are copied only when present in the source records.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AnalogProvenance = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = '1.0.0';
  var NODE_TYPES = ['source', 'dataset', 'observation', 'transformation', 'qc_decision', 'feature_value', 'match_input', 'score_component', 'report_statement', 'chart'];

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isStr(v) { return typeof v === 'string' && v.trim().length > 0; }

  // ------------------------------------------------------ stable serialization
  /** JSON with object keys sorted recursively; undefined members are dropped. Same data => same string. */
  function stableStringify(value) {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'number' && !isFinite(value)) throw new TypeError('Cannot serialize a non-finite number.');
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) return '[' + value.map(function (v) { return v === undefined ? 'null' : stableStringify(v); }).join(',') + ']';
    return '{' + Object.keys(value).sort().filter(function (k) { return value[k] !== undefined; }).map(function (k) { return JSON.stringify(k) + ':' + stableStringify(value[k]); }).join(',') + '}';
  }

  // ------------------------------------------------------------------ SHA-256
  var K256 = [], H0 = [];
  (function init() {
    var primes = [], n = 2;
    while (primes.length < 64) { var ok = true; for (var i = 0; i < primes.length; i++) if (n % primes[i] === 0) { ok = false; break; } if (ok) primes.push(n); n++; }
    function frac32(x) { return Math.floor((x - Math.floor(x)) * 4294967296) >>> 0; }
    for (var j = 0; j < 64; j++) K256.push(frac32(Math.cbrt(primes[j])));
    for (var k = 0; k < 8; k++) H0.push(frac32(Math.sqrt(primes[k])));
  })();
  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) { var cp = 0x10000 + ((c & 0x3ff) << 10) + (str.charCodeAt(++i) & 0x3ff); out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)); }
      else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  /** SHA-256 of a string (UTF-8), as lowercase hex. Verified against Node's crypto in the test suite. */
  function sha256Hex(str) {
    var bytes = utf8Bytes(String(str)), bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0;
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255, (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var h = H0.slice(), w = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      for (var t = 0; t < 16; t++) w[t] = ((bytes[off + 4 * t] << 24) | (bytes[off + 4 * t + 1] << 16) | (bytes[off + 4 * t + 2] << 8) | bytes[off + 4 * t + 3]) >>> 0;
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3), s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25), ch = (e & f) ^ (~e & g), t1 = (hh + S1 + ch + K256[t] + w[t]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22), maj = (a & b) ^ (a & c) ^ (b & c), t2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    return h.map(function (x) { return ('00000000' + x.toString(16)).slice(-8); }).join('');
  }
  function hashOf(value) { return sha256Hex(stableStringify(value)); }

  // -------------------------------------------------------------------- graph
  /**
   * A provenance graph. Edges point in the direction of data flow: input -> output.
   * Methods: addNode, addEdge, addTransformation, addDerived, lineage, downstream, evidenceBasis, citations, explain, validate, toJSON.
   */
  function createGraph() {
    var nodes = {}, edges = [], edgeKeys = {};

    function addNode(n) {
      if (!isObj(n) || !isStr(n.id)) throw new TypeError('A node needs a string id.');
      if (NODE_TYPES.indexOf(n.type) === -1) throw new TypeError('Unknown node type "' + n.type + '". Allowed: ' + NODE_TYPES.join(', ') + '.');
      if (nodes[n.id]) {
        if (stableStringify(nodes[n.id]) === stableStringify(n)) return n.id; // idempotent
        throw new Error('Node "' + n.id + '" already exists with different content.');
      }
      nodes[n.id] = JSON.parse(JSON.stringify(n));
      return n.id;
    }
    function ensureNode(n) { return nodes[n.id] ? n.id : addNode(n); }
    function addEdge(from, to, relation) {
      if (!nodes[from]) throw new Error('Edge source "' + from + '" does not exist.');
      if (!nodes[to]) throw new Error('Edge target "' + to + '" does not exist.');
      var key = from + '>' + to + ':' + (relation || 'flows_to');
      if (edgeKeys[key]) return;
      edgeKeys[key] = true; edges.push({ from: from, to: to, relation: relation || 'flows_to' });
    }
    /**
     * Record a transformation. inputs/outputs must already exist as nodes.
     * spec: { id, operation, version, parameters, at, software, inputs[], outputs[], warnings[], rejected[] }
     */
    function addTransformation(spec) {
      if (!isStr(spec.operation) || !isStr(spec.version)) throw new TypeError('A transformation needs operation and version.');
      var id = addNode({ id: spec.id, type: 'transformation', data: {
        operation: spec.operation, version: spec.version, parameters: spec.parameters || {}, at: spec.at || null,
        software: spec.software || null, warnings: spec.warnings || [], rejected: spec.rejected || [] } });
      (spec.inputs || []).forEach(function (i) { addEdge(i, id, 'input'); });
      (spec.outputs || []).forEach(function (o) { addEdge(id, o, 'output'); });
      return id;
    }
    /** Add a downstream node (match_input, score_component, report_statement, chart, feature_value, qc_decision) with its inputs. */
    function addDerived(type, id, inputs, data) {
      addNode({ id: id, type: type, data: data || {} });
      (inputs || []).forEach(function (i) { addEdge(i, id, 'input'); });
      return id;
    }

    function upstreamIds(id) {
      var seen = {}, order = [];
      (function walk(n) {
        if (seen[n]) return; seen[n] = true;
        edges.filter(function (e) { return e.to === n; }).forEach(function (e) { walk(e.from); });
        order.push(n);
      })(id);
      return order; // inputs first
    }
    function lineage(id) {
      if (!nodes[id]) throw new Error('Unknown node "' + id + '".');
      var ids = upstreamIds(id), set = {}; ids.forEach(function (i) { set[i] = true; });
      return { nodes: ids.map(function (i) { return nodes[i]; }), edges: edges.filter(function (e) { return set[e.from] && set[e.to]; }) };
    }
    function downstream(id) {
      if (!nodes[id]) throw new Error('Unknown node "' + id + '".');
      var seen = {}, out = [];
      (function walk(n) { edges.filter(function (e) { return e.from === n; }).forEach(function (e) { if (!seen[e.to]) { seen[e.to] = true; out.push(nodes[e.to]); walk(e.to); } }); })(id);
      return out;
    }
    /**
     * What kind of evidence supports a node: counts of upstream observation statuses, whether any calculation took place,
     * and a plain classification. 'contains_non_real' wins over everything else.
     */
    function evidenceBasis(id) {
      var lin = lineage(id), counts = { observed: 0, derived: 0, reported: 0, simulated: 0, illustrative: 0, unknown: 0 }, tx = [], obsIds = [];
      lin.nodes.forEach(function (n) {
        if (n.type === 'observation') { var s = n.data && n.data.status; counts[Object.prototype.hasOwnProperty.call(counts, s) ? s : 'unknown']++; obsIds.push(n.id); }
        if (n.type === 'transformation') tx.push({ id: n.id, operation: n.data.operation, version: n.data.version });
      });
      var total = obsIds.length, cls;
      if (total === 0) cls = 'no_observations';
      else if (counts.simulated + counts.illustrative > 0) cls = 'contains_non_real';
      else if (counts.unknown > 0) cls = 'contains_unknown';
      else if (counts.derived > 0) cls = 'calculated_from_observations';
      else if (counts.reported > 0 && counts.observed === 0) cls = 'literature_reported';
      else cls = 'measured';
      return { classification: cls, observationCount: total, statusCounts: counts, isCalculated: tx.length > 0 || counts.derived > 0, transformations: tx, observationIds: obsIds };
    }
    /** Citations present in upstream source/dataset nodes. Lists nodes that have none; never invents one. */
    function citations(id) {
      var found = [], missing = [];
      lineage(id).nodes.forEach(function (n) {
        if (n.type !== 'source' && n.type !== 'dataset') return;
        var d = n.data || {}, any = isStr(d.citation) || isStr(d.doi) || isStr(d.sourceUrl) || isStr(d.landingPageUrl);
        if (any) found.push({ nodeId: n.id, type: n.type, name: d.name || null, citation: d.citation || null, doi: d.doi || null, sourceUrl: d.sourceUrl || null, landingPageUrl: d.landingPageUrl || null });
        else missing.push(n.id);
      });
      return { found: found, missingCitation: missing };
    }
    function explain(id) {
      var node = nodes[id]; if (!node) throw new Error('Unknown node "' + id + '".');
      var lin = lineage(id), basis = evidenceBasis(id), lines = [];
      lin.nodes.forEach(function (n) {
        if (n.type === 'source') lines.push('Source: ' + ((n.data && n.data.name) || n.id));
        else if (n.type === 'dataset') lines.push('Dataset: ' + ((n.data && n.data.name) || n.id) + (n.data && n.data.productVersion ? ' (version ' + n.data.productVersion + ')' : ''));
        else if (n.type === 'observation') lines.push('Observation ' + n.id + ' [' + ((n.data && n.data.status) || 'unknown') + ']' + (n.data && n.data.feature ? ' of ' + n.data.feature : ''));
        else if (n.type === 'transformation') lines.push('Transformation ' + n.data.operation + ' v' + n.data.version + (n.data.at ? ' at ' + n.data.at : ''));
        else lines.push(n.type + ' ' + n.id);
      });
      return { id: id, evidenceBasis: basis, steps: lines, text: node.id + ' is ' + basis.classification.replace(/_/g, ' ') + '; ' + (basis.isCalculated ? 'it involves calculation' : 'no calculation recorded') +
        '. Lineage: ' + lines.join(' -> ') + '.' };
    }
    /** Dangling edges, cycles, malformed transformations. Returns { ok, errors[] }. */
    function validate() {
      var errors = [];
      edges.forEach(function (e) { if (!nodes[e.from] || !nodes[e.to]) errors.push('Dangling edge ' + e.from + ' -> ' + e.to); });
      Object.keys(nodes).forEach(function (k) { var n = nodes[k]; if (n.type === 'transformation' && (!n.data || !isStr(n.data.operation) || !isStr(n.data.version))) errors.push('Transformation ' + k + ' lacks operation/version'); });
      var state = {};
      function dfs(n, path) {
        if (state[n] === 2) return; if (state[n] === 1) { errors.push('Cycle through ' + path.concat(n).join(' -> ')); return; }
        state[n] = 1; edges.filter(function (e) { return e.from === n; }).forEach(function (e) { dfs(e.to, path.concat(n)); }); state[n] = 2;
      }
      Object.keys(nodes).forEach(function (k) { dfs(k, []); });
      return { ok: errors.length === 0, errors: errors };
    }
    function toJSON() {
      return { provenanceVersion: VERSION,
        nodes: Object.keys(nodes).sort().map(function (k) { return nodes[k]; }),
        edges: edges.slice().sort(function (a, b) { return (a.from + '>' + a.to + a.relation) < (b.from + '>' + b.to + b.relation) ? -1 : 1; }) };
    }
    return { addNode: addNode, ensureNode: ensureNode, addEdge: addEdge, addTransformation: addTransformation, addDerived: addDerived,
      lineage: lineage, downstream: downstream, evidenceBasis: evidenceBasis, citations: citations, explain: explain, validate: validate, toJSON: toJSON,
      has: function (id) { return !!nodes[id]; }, get: function (id) { return nodes[id] ? JSON.parse(JSON.stringify(nodes[id])) : null; }, size: function () { return { nodes: Object.keys(nodes).length, edges: edges.length }; } };
  }

  function fromJSON(doc) {
    if (!isObj(doc) || !Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) throw new TypeError('Not a provenance document.');
    var g = createGraph();
    doc.nodes.forEach(function (n) { g.addNode(n); });
    doc.edges.forEach(function (e) { g.addEdge(e.from, e.to, e.relation); });
    return g;
  }

  /**
   * Build graph nodes for a list of observations (source, dataset, observation, and one transformation per processingHistory step).
   * Only fields present in the records are copied. Returns the graph.
   */
  function fromObservations(observations, graph) {
    var g = graph || createGraph();
    (observations || []).forEach(function (o) {
      if (!isObj(o) || !isStr(o.id)) return;
      var p = isObj(o.provenance) ? o.provenance : {}, prev = null;
      if (isStr(p.sourceName)) { prev = g.ensureNode({ id: 'source:' + p.sourceName, type: 'source', data: { name: p.sourceName, sourceUrl: p.sourceUrl || null, citation: p.citation || null, doi: p.doi || null, license: p.license || null } }); }
      if (isStr(p.datasetId)) {
        var ds = g.ensureNode({ id: 'dataset:' + p.datasetId, type: 'dataset', data: { name: p.datasetTitle || p.datasetId, datasetId: p.datasetId, productVersion: p.productVersion || null, collection: p.collection || null,
          landingPageUrl: p.landingPageUrl || null, doi: p.doi || null, citation: p.citation || null, sourceUrl: p.sourceUrl || null } });
        if (prev) g.addEdge(prev, ds, 'provided'); // addEdge is idempotent
        prev = ds;
      }
      var obsId = 'obs:' + o.id;
      g.addNode({ id: obsId, type: 'observation', data: { observationId: o.id, feature: o.feature || null, body: o.body || null, status: o.dataStatus || 'unknown',
        value: o.measurement ? o.measurement.value : null, unit: o.measurement ? o.measurement.unit : null } });
      var steps = Array.isArray(o.processingHistory) ? o.processingHistory : [];
      steps.forEach(function (s, i) {
        var tid = g.addTransformation({ id: 'tx:' + o.id + ':' + i, operation: s.step, version: s.tool || 'unspecified', parameters: s.parameters || { description: s.description }, at: s.at || null, inputs: prev ? [prev] : [], outputs: [] });
        prev = tid;
      });
      if (prev) g.addEdge(prev, obsId, steps.length ? 'output' : 'provided');
    });
    return g;
  }

  /** Reproducibility record: hashes of configuration, inputs and (optionally) the graph, plus software versions. */
  function reproRecord(spec) {
    return { reproVersion: VERSION, configHash: hashOf(spec.config === undefined ? null : spec.config),
      inputsHash: hashOf((spec.inputIds || []).slice().sort()), inputCount: (spec.inputIds || []).length,
      graphHash: spec.graph ? hashOf(spec.graph.toJSON()) : null, software: spec.software || {}, createdAt: spec.at || null,
      hashAlgorithm: 'sha256 over stable (sorted-key) JSON' };
  }

  return { VERSION: VERSION, NODE_TYPES: NODE_TYPES, stableStringify: stableStringify, sha256Hex: sha256Hex, hashOf: hashOf,
    createGraph: createGraph, fromJSON: fromJSON, fromObservations: fromObservations, reproRecord: reproRecord };
}));

