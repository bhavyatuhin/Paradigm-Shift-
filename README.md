# Paradigm Shift

**A browser-based prototype for exploring Earth environments as analogs for Moon and Mars surface operations.**

## Live demo

After enabling GitHub Pages, the URL will be:

`https://YOUR-GITHUB-USERNAME.github.io/paradigm-shift/`

Replace `YOUR-GITHUB-USERNAME` with the repository owner's GitHub username.

## Publish with GitHub Pages

1. Create or open a **public** GitHub repository named `paradigm-shift`.
2. Upload the contents of this folder to the repository root. Make sure `index.html` is at the root (not inside another folder).
3. Open **Settings → Pages**.
4. Under **Build and deployment**, choose **Deploy from a branch**.
5. Select branch `main` and folder `/ (root)`, then **Save**.
6. Wait for GitHub Pages to finish publishing. The URL appears in Settings → Pages.

## Important scientific scope and limitations

This is a prototype, not a validated planetary site-selection system.

- The default global scan uses an illustrative/simulated grid. Do not describe its scores or highlighted cells as measured NASA observations.
- The separate **Real discovery** workflow accepts candidate coordinates and can request NASA POWER monthly climate data from the browser. The handoff records that live NASA POWER responses had **not** been verified at the time it was written; test the live probe before relying on retrieved results.
- NASADEM terrain analysis requires the user to import compatible elevation tiles. Coverage is limited to approximately 60°N–56°S.
- Numeric MOLA (Mars) and LOLA (Moon) elevation data are not bundled. The planetary reference workflow requires imported ASCII-grid data.
- Map layers are visual context, not numeric elevation or validated scientific measurements.
- The ranking is a similarity measure under researcher-defined targets and tolerances. It is not a probability, confidence estimate, landing-safety assessment, or mission-suitability determination.
- Missing or incompatible evidence should remain missing; do not treat it as zero.

See [`docs/DEVELOPMENT_HANDOFF.md`](docs/DEVELOPMENT_HANDOFF.md) for architecture, prior tests, known limitations and the exact version history.

## Project files

- `index.html` — latest handoff-designated working app (`Paradigm_Shift_2.html`), renamed for static hosting.
- `tests/` — previously used Node/Playwright test scripts. Their fixtures are synthetic; they are not proof of real NASA data integration.
- `docs/DEVELOPMENT_HANDOFF.md` — detailed development handoff.

## Attribution and third-party services

The application loads some libraries, fonts, and map resources from third-party hosts. An internet connection is required for those resources. Review and preserve third-party licenses and source attributions before redistribution. The project handoff notes that the globe texture is from Solar System Scope under CC BY 4.0; confirm the in-app attribution and license requirements in the published copy.

## License

No license file was supplied in the recovered handoff package. Add the license required by the challenge/submission terms before claiming the repository is open-source under a particular license.
