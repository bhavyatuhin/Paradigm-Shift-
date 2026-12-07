# Scientific modules

These files are exact source extractions from the existing inline application scripts in `index.html` on the baseline `main` commit. They are being separated on `scientific-rebuild` so the scientific core can be tested independently.

**Important:** until the application is explicitly switched to load these files, `index.html` remains the runtime source of truth and these extracted files are audit/test copies. Do not edit one copy without synchronizing and testing the other. The next refactor will make these files authoritative and replace the duplicate inline blocks with ordered script references.

Modules:
- `analog-data-core.js`
- `analog-uncertainty.js`
- `analog-temporal.js`
- `analog-provenance.js`
- `analog-matching-engine.js`
- `analog-mission-profiles.js`
- `analog-report.js`
- `terrain-nasadem.js`

The modules are not evidence that any external data service has been verified. Synthetic values remain test fixtures only.
