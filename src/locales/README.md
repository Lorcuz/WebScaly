# Interface translations

WebScaly's interface follows Chrome's display language, and Settings → Behavior → Language can choose another one.
English (`en/`) is the source; every other folder has the same keys.

| File | Contains | Loaded by |
| --- | --- | --- |
| `<language>/ui.json` | Popup, Settings, compatibility player and benchmark text | The extension page that needs it, one language at a time |
| `<language>/runtime.json` | Text drawn on websites (toolbar, toasts, HUD, comparison labels) and status messages | Bundled for every language, so pages never fetch extension files |

Languages: `en`, `de`, `es`, `fr`, `it`, `ja`, `ko`, `pt-BR`, `pt-PT`, `ro`, `ru`, `zh-CN`, `zh-TW`.
Chrome languages without their own folder use English; `pt` uses `pt-PT`, `zh-HK` and `zh-MO` use `zh-TW`.

## Rules

- **Whole sentences.** A message is one key, never fragments joined in code. `{name}` placeholders are filled at
  run time (a host name, an engine, a number) and may move anywhere in the sentence; keep their names unchanged.
- **Emphasis.** `<b>…</b>` is the only markup and appears as often as in English. Text is always inserted as text,
  never as HTML.
- **Plural forms.** Keys ending in `_one`, `_few`, `_many`, `_other` are one message. Each language provides the
  forms its rules need (`Intl.PluralRules`): `_one`/`_other` for most, `_one`/`_few`/`_other` for Romanian,
  `_one`/`_few`/`_many`/`_other` for Russian, `_other` only for Chinese, Japanese and Korean.
- **Tight spots.** Popup buttons, status pills, toolbar menus, comparison labels, HUD rows and Settings section
  names have length limits (see `TIGHT` in `tests/unit/i18n.test.ts`).
- **Names stay as they are:** WebScaly, Anime4K, FSRCNNX, WebGPU, WebGL, Chrome, GPU, fps, ms.
- **Privacy text keeps every promise and every limit** of the English text, no more and no less.
- **Technical details stay raw.** Graphics-driver errors, Copy report and raw status are not translated, so bug
  reports stay readable.

## Changing text

1. Edit or add the English key in `en/`.
2. Add the same key to every other language (a native speaker's wording is best).
3. Run `npm test`: `tests/unit/i18n.test.ts` checks keys, placeholders, emphasis, plural forms, length limits and
   leftover English for every language; `npm run test:browser -- i18n.spec.ts` checks language switching.

## Adding a language

Add its code to `LOCALES` in `src/shared/settings-core.ts`, its own name to `LOCALE_NAMES` and any Chrome
language-tag mapping to `matchLocale` in `src/shared/i18n.ts`, its `runtime.json` import in
`src/shared/i18n-runtime.ts`, and both catalog files here.

## Credits

Thank you to everyone who improves these translations.

- **Japanese:** builds on a community contribution by sosboy-san ([pull request #1](https://github.com/Lorcuz/WebScaly/pull/1)).

Other languages were prepared for 0.6.0 and have not yet been reviewed by native speakers. Corrections are very welcome:
open an issue or a pull request that changes the language's files here, and you will be credited in this list and in
the changelog.
