
/*!
 * analog-mission-profiles.js (v0.1.0)
 * Versioned mission-profile TEMPLATES for analog-matching-engine.js. Every profile here is an ILLUSTRATIVE TEMPLATE, not a verified
 * representation of any mission, and no number below is presented as a NASA requirement.
 *   targetStatus:  'reported' = a value quoted from a named source (still must be confirmed on the canonical page)
 *                  'illustrative' / 'undefined' = placeholder a researcher must replace
 *   tolerance.basis 'illustrative' = a design choice that turns a distance into a 0..1 closeness. It is not a scientific uncertainty.
 * A profile feature that the data core cannot define, or that Earth data cannot supply, is listed with an explicit reason so the
 * engine returns insufficient_evidence instead of a guess.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.AnalogMissionProfiles = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var NSSDCA = 'https://nssdc.gsfc.nasa.gov/planetary/factsheet/marsfact.html';
  var JPL = 'https://www.jpl.nasa.gov/news/press_kits/insight/launch/facts/mars-at-a-glance';
  var PROFILES = [
    {
      profileId: 'mars-cold-terrain-demo', version: '0.1.0', status: 'illustrative_template', body: 'Mars',
      title: 'Mars: cold terrain screening (demo template for the website data)',
      missionContext: 'Generic cold, gentle-terrain surface operations. No specific mission is represented.',
      researchQuestion: 'Which scanned Earth regions are cold and have gentle terrain, as a first screen for Mars-like field tests?',
      intendedApplication: 'Demonstration of the matching engine on the website scan results (simulated data).',
      features: [
        { feature: 'temperature_mean', role: 'informational', weight: null, unavailableReason: 'Not scored across worlds: the cited Mars value is a surface/near-surface average, while the available Earth adapter supplies 2 m air temperature. These are different measurands; a matched Mars/Earth thermal dataset and explicit comparison definition are required.',
          comparison: { method: 'target_value', target: 214, unit: 'K', tolerance: { value: 30, unit: 'K', basis: 'illustrative' } },
          targetStatus: 'reported', targetSource: { name: 'NASA NSSDCA Mars Fact Sheet (average temperature about 214 K); read from a search-result copy on 2026-10-11, confirm on the canonical page', url: NSSDCA },
          alternatives: [{ value: 220, unit: 'K', name: 'NASA JPL "Mars at a glance" (about -53 C)', url: JPL }],
          whyItMatters: 'Cold-regime operation: freeze-thaw, cold-soaked hardware.', caveat: 'Mars values are surface or near-surface averages that vary with latitude, season and time of day; Earth values here are not the same quantity.' },
        { feature: 'slope', role: 'required', weight: 2, weightRationale: 'Illustrative: rover mobility depends on terrain slope.',
          comparison: { method: 'max', target: 15, unit: 'deg', tolerance: { value: 10, unit: 'deg', basis: 'illustrative' } },
          targetStatus: 'illustrative', targetSource: { name: 'Placeholder: a real slope limit is vehicle- and mission-specific and is not supplied here', url: null },
          whyItMatters: 'Mobility and traverse planning.', caveat: 'The 15 degree figure is a placeholder, not a requirement.' },
        { feature: 'elevation', role: 'informational', weight: null, whyItMatters: 'Context for logistics.', caveat: 'No defensible Mars target is supplied, so it is reported, not scored.' }
      ],
      hardConstraints: [],
      minimumEvidence: { minWeightedCoverage: 0.6, minScoredFeatures: 1, requireAllRequired: true },
      missingDataPolicy: { policy: 'not_scored_report_coverage', description: 'A feature without compatible usable data is not scored (never zero).' },
      caveats: ['Two features cannot characterise a Mars analog: geology, atmosphere, radiation and many other properties are not assessed.', 'A high closeness is a screening signal, not a recommendation.'],
      references: [{ name: 'NASA NSSDCA Mars Fact Sheet', url: NSSDCA }, { name: 'NASA JPL Mars at a glance', url: JPL }]
    },
    {
      profileId: 'mars-cold-arid-terrain-ops', version: '0.1.0', status: 'illustrative_template', body: 'Mars',
      title: 'Mars: cold and arid field operations (template)',
      missionContext: 'Generic cold, dry surface operations. No specific mission is represented.',
      researchQuestion: 'Which Earth locations share a cold, hyper-arid climatic regime with present-day Mars, as a first screen for field-test site selection?',
      intendedApplication: 'Environmental analog screening for equipment and procedure testing (not geology, not habitability).',
      features: [
        { feature: 'temperature_mean', role: 'informational', weight: null, unavailableReason: 'Not scored across worlds: the cited Mars value is a surface/near-surface average, while the available Earth adapter supplies 2 m air temperature. These are different measurands; a matched Mars/Earth thermal dataset and explicit comparison definition are required.',
          comparison: { method: 'target_value', target: 214, unit: 'K', tolerance: { value: 30, unit: 'K', basis: 'illustrative' } },
          targetStatus: 'reported', targetSource: { name: 'NASA NSSDCA Mars Fact Sheet (average temperature about 214 K); value read from a search-result copy on 2026-10-11, confirm on the canonical page', url: NSSDCA },
          alternatives: [{ value: 220, unit: 'K', name: 'NASA JPL "Mars at a glance" (about -53 C)', url: JPL }],
          whyItMatters: 'Cold-regime operation: freeze-thaw, cold-soaked hardware, ice stability.',
          caveat: 'Mars values are surface or near-surface averages that vary strongly with latitude, season and time of day; Earth values are usually 2 m air temperature. Not equivalent quantities.' },
        { feature: 'aridity_index', role: 'required', weight: 2, weightRationale: 'Illustrative: extreme dryness is the second defining property of the target regime.', unavailableReason: 'Not scored across worlds: a terrestrial UNEP precipitation/potential-evapotranspiration index is not a validated Mars dryness measurand. A traceable Mars climate product and a physically defined cross-world dryness metric are required.'
          comparison: { method: 'max', target: 0.05, unit: '1', tolerance: { value: 0.05, unit: '1', basis: 'illustrative' } },
          methodMustMatch: 'UNEP', targetStatus: 'illustrative', targetSource: { name: 'UNEP aridity-index classification places hyper-arid below about 0.05 (commonly cited; not verified in this session)', url: null },
          whyItMatters: 'Dryness limits liquid water, weathering and biology, as on present-day Mars.',
          caveat: 'Only an aridity index defined as precipitation / potential evapotranspiration (UNEP) is compared. A project-defined index is a different quantity and is rejected as incompatible.' },
        { feature: 'elevation', role: 'informational', weight: null, whyItMatters: 'Context for pressure and logistics.', caveat: 'No defensible Mars target is supplied, so it is reported, not scored.' },
        { feature: 'slope', role: 'informational', weight: null, whyItMatters: 'Rover mobility depends on slope.', caveat: 'A slope limit is mission-specific (vehicle design). None is invented here; set one for a real mission.' }
      ],
      hardConstraints: [
        { id: 'not-hot-annual-mean', feature: 'temperature_mean', op: '<=', value: 300, unit: 'K', status: 'illustrative', rationale: 'Illustrative: removes regions that are warm year-round (annual mean above about 27 C), which are clearly unlike a cold-arid regime. A researcher must confirm or remove it.' }
      ],
      minimumEvidence: { minWeightedCoverage: 0.6, minScoredFeatures: 2, requireAllRequired: true },
      missingDataPolicy: { policy: 'not_scored_report_coverage', description: 'A feature without compatible usable data is not scored (never zero). Similarity is returned only if the minimum-evidence rules are met.' },
      caveats: ['Two climatic features cannot characterise a Mars analog: geology, terrain, radiation and atmosphere are not assessed.', 'A high closeness here is a screening signal, not a recommendation.'],
      references: [{ name: 'NASA NSSDCA Mars Fact Sheet', url: NSSDCA }, { name: 'NASA JPL Mars at a glance', url: JPL }]
    },
    {
      profileId: 'mars-basaltic-volcanic-geology', version: '0.1.0', status: 'illustrative_template', body: 'Mars',
      title: 'Mars: volcanic / basaltic geology (template, not evaluable with current data)',
      missionContext: 'Geological analog research on basaltic terrain.',
      researchQuestion: 'Which Earth locations have basaltic volcanic geology comparable to selected Martian terrain?',
      intendedApplication: 'Geological field-method testing.',
      features: [
        { feature: 'basaltic_lithology_fraction', role: 'required', weight: 3, weightRationale: 'Illustrative.', unavailableReason: 'No feature definition in analog-data-core and no integrated lithology dataset.', whyItMatters: 'Defines the analog.' },
        { feature: 'surface_age_class', role: 'required', weight: 2, weightRationale: 'Illustrative.', unavailableReason: 'No feature definition and no dataset; comparing ages across worlds also needs a defensible method.', whyItMatters: 'Weathering and surface-process context.' },
        { feature: 'slope', role: 'informational', weight: null, whyItMatters: 'Terrain context.', caveat: 'No threshold supplied.' }
      ],
      hardConstraints: [], minimumEvidence: { minWeightedCoverage: 0.6, minScoredFeatures: 2, requireAllRequired: true },
      missingDataPolicy: { policy: 'not_scored_report_coverage', description: 'Required features are unavailable, so every candidate is insufficient_evidence by design.' },
      caveats: ['This template exists to show the engine refuses to rank when the required evidence does not exist. It needs lithology data and a researcher-defined comparison method.'], references: []
    },
    {
      profileId: 'moon-south-pole-terrain-illumination', version: '0.1.0', status: 'illustrative_template', body: 'Moon',
      title: 'Moon: south-polar terrain and illumination (template, Earth data cannot supply illumination)',
      missionContext: 'Lunar polar terrain and illumination-related research.',
      researchQuestion: 'Which Earth locations reproduce lunar-polar terrain slope while illumination geometry is handled separately?',
      intendedApplication: 'Terrain-operations testing; illumination and ice research need other evidence.',
      features: [
        { feature: 'slope', role: 'required', weight: 3, weightRationale: 'Illustrative.', comparison: { method: 'max', target: 15, unit: 'deg', tolerance: { value: 10, unit: 'deg', basis: 'illustrative' } }, targetStatus: 'illustrative', targetSource: { name: 'Placeholder: no verified lunar-polar slope requirement is supplied', url: null }, whyItMatters: 'Mobility on polar terrain.', caveat: 'A slope limit is vehicle- and mission-specific.' },
        { feature: 'illumination_fraction', role: 'required', weight: 3, weightRationale: 'Illustrative.', unavailableReason: 'Lunar polar illumination geometry cannot be reproduced by an Earth site; it needs a modelled illumination dataset and is not defined in the data core.', whyItMatters: 'Power, thermal environment and ice stability.' },
        { feature: 'ice_abundance', role: 'informational', weight: null, whyItMatters: 'Resource context.', caveat: 'No defensible target supplied.' }
      ],
      hardConstraints: [], minimumEvidence: { minWeightedCoverage: 0.6, minScoredFeatures: 2, requireAllRequired: true },
      missingDataPolicy: { policy: 'not_scored_report_coverage', description: 'The illumination requirement is unavailable, so Earth candidates are insufficient_evidence by design.' },
      caveats: ['Earth has no analog for permanently shadowed regions or polar illumination geometry.'], references: []
    }
  ];
  function get(id) { return PROFILES.filter(function (p) { return p.profileId === id; })[0] || null; }
  return { VERSION: '0.1.0', PROFILES: PROFILES, get: get };
}));

