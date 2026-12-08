#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const Terrain = require("../science/terrain-nasadem.js");

const gridPath = process.argv[2] || "artifacts/mola-olympus-region.asc";
const manifestPath = process.argv[3] || "artifacts/mola-olympus-region.json";
const ascii = fs.readFileSync(gridPath, "ascii");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const meta = { ...manifest, manifest };

const parsed = Terrain.parseAscGrid(ascii, meta);
if (!parsed.ok) {
  console.error(JSON.stringify({ status: "FAIL", stage: "parse", errors: parsed.errors }, null, 2));
  process.exit(1);
}

// Olympus Mons lies inside the independently verified crop. This is a pipeline
// verification point, not a claim that the site is a validated Earth analog.
const site = {
  id: "MOLA-OLYMPUS-PIPELINE-CHECK",
  name: "Olympus Mons common-grid pipeline check",
  lat: 18.65,
  lon: 226.2,
  radiusKm: 10
};
const options = {
  outputSpacingM: 500,
  baselineM: 500,
  minSourceCoverage: 0.2,
  minCoverage: 0.2
};
const result = Terrain.analysePlanetSiteAtScale(site, parsed.grid, meta, options);

const strictResult = Terrain.analysePlanetSiteAtScale(site, parsed.grid, meta, {
  outputSpacingM: 500,
  baselineM: 500,
  minSourceCoverage: 0.9,
  minCoverage: 0.9
});
const report = {
  status: result.status,
  interpretation: "The 0.2 coverage thresholds below are a permissive pipeline smoke test, not a validated analog-comparison threshold. The 0.9 diagnostic records whether this particular real MOLA footprint supports the stricter default without relaxing it.", 
  strict90Diagnostic: {
    status: strictResult.status,
    coverage: strictResult.coverage,
    slopeSamples: strictResult.calculated && strictResult.calculated.distributions && strictResult.calculated.distributions.slope_deg ? strictResult.calculated.distributions.slope_deg.sampleCount : 0,
    triSamples: strictResult.calculated && strictResult.calculated.distributions && strictResult.calculated.distributions.tri_m ? strictResult.calculated.distributions.tri_m.sampleCount : 0,
    reasons: strictResult.reasons || []
  },
  site,
  options,
  coverage: result.coverage,
  calculated: result.calculated,
  provenance: result.provenance,
  reasons: result.reasons || []
};
fs.writeFileSync("artifacts/mola-terrain-pipeline-report.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

if (result.status !== "ok") {
  console.error("Real MOLA data could not support the requested common-grid terrain analysis.");
  process.exit(1);
}
if (!result.provenance || !result.provenance.resampling ||
    result.provenance.outputSampleSpacingM.x !== options.outputSpacingM ||
    result.provenance.outputSampleSpacingM.y !== options.outputSpacingM ||
    result.provenance.slopeBaselineXM !== options.baselineM ||
    result.provenance.slopeBaselineYM !== options.baselineM) {
  console.error("Achieved terrain scale does not match the requested physical support.");
  process.exit(1);
}
for (const key of ["slope_deg", "tri_m"]) {
  const distribution = result.calculated.distributions && result.calculated.distributions[key];
  if (!distribution || distribution.sampleCount < 9 || distribution.values.length !== 21) {
    console.error("Missing or insufficient real-data terrain distribution: " + key);
    process.exit(1);
  }
}
if (!result.provenance.countMask || !result.provenance.sourceFiles ||
    !result.provenance.sourceFiles.length ||
    result.provenance.sourceFiles.some((file) => !/^[a-f0-9]{64}$/i.test(file.sha256 || ""))) {
  console.error("MOLA count-mask or source checksum provenance is incomplete.");
  process.exit(1);
}
console.log(JSON.stringify({
  verification: "PASS",
  scope: "Real MOLA MEGT/MEGC crop through common metric-grid elevation aggregation, then Horn slope and Riley TRI",
  outputSpacingM: options.outputSpacingM,
  derivativeBaselineM: options.baselineM,
  sourceCoverageThreshold: options.minSourceCoverage,
  interpretation: "Permissive pipeline smoke test only; do not treat as an analog score or validated comparison threshold.",
  strict90Diagnostic: report.strict90Diagnostic,
  validFootprintFraction: result.coverage.fraction,
  meanSourceCellCoverage: result.coverage.meanSourceCellCoverage,
  slopeSamples: result.calculated.distributions.slope_deg.sampleCount,
  triSamples: result.calculated.distributions.tri_m.sampleCount,
  sourceFiles: result.provenance.sourceFiles.map((file) => ({ name: file.name, sha256: file.sha256 }))
}, null, 2));
