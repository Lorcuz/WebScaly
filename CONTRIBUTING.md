# Contributing to WebScaly

Start with a small issue describing the problem or proposed improvement. For a fix, include a reproduction, the behavior after your change and relevant validation. Keep the extension local, opt-in, lightweight and enhancement-focused.

## Development

Use Node.js 22.12+ or 24 LTS and npm. Run `npm ci`, `npm test`, `npm run lint` and `npm run build`. Install test Chromium with `npx playwright install chromium`, then run `npm run test:browser`. `npm run dev` starts the local development UI; extension behavior needs a built unpacked `dist` installation.

The GitHub Actions workflow runs unit tests, lint, build, packaging and a dependency audit. It cannot run the browser or GPU tests, because hosted runners have no graphics device: run `npm run test:browser` (and `npm run test:gpu` for rendering changes) on your own machine and say so in the pull request. See [docs/TESTING.md](docs/TESTING.md).

Use generated or redistributable video for tests. Keep profiles, traces, device reports, secret keys and personal paths out of source control. Do not add remote executable code, analytics, network requests or unnecessary permissions. Include fallbacks and cleanup for new graphics features; simulated capabilities do not qualify physical hardware.

## Translations

Interface text lives in `src/locales/<language>/ui.json` (pages) and `runtime.json` (text drawn on websites and status messages); English is the source. Change English text there, never in code, and add the same key to every language. See [src/locales/README.md](src/locales/README.md) for the rules (placeholders, plural forms, length limits); `npm test` checks every language. Corrections from native speakers are welcome.

## Licensing

Contributions to WebScaly-authored material are provided under the root MIT license. Existing third-party files retain their separate terms and copyright notices. Changes to FSRCNNX-derived material must preserve LGPL source and replacement/rebuild material. Document any new dependency or asset in THIRD_PARTY_NOTICES.md.

## Pull requests

Explain the concrete problem and the resulting behavior. Run checks appropriate to the change, list any known limits, and update user documentation and `CHANGELOG.md` when behavior changes. A focused patch is easier to review than a collection of unrelated changes.
