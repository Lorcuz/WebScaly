# Upgrade notes

## Upgrade to 0.6.0

No new permissions are required. Approved websites, presets and settings are kept. Setup opens by itself only after a new installation; after an update, open it from Settings → Setup.

- **A stronger default picture.** The default profile and website profiles that still use the 0.5 default picture (Balanced, sharpening 35%, denoise 12%, deband 0) move once to the Quality level of their engine. Profiles you changed by hand keep your values. For a softer picture choose Balanced or Fast, or lower sharpening in Settings → Enhancement.
- **Quality levels set the detail sliders.** Choosing an engine or a quality level now also sets sharpening, denoise and deband to that level's values (sharpening · denoise · deband):

  | Engine | Fast | Balanced | Quality (default) |
  | --- | --- | --- | --- |
  | Spatial Detail | 50% · 12% · 10% | 70% · 20% · 20% | 90% · 25% · 30% |
  | Anime4K | 40% · 20% · 20% | 55% · 25% · 35% | 75% · 30% · 45% |
  | FSRCNNX | 35% · 10% · 10% | 50% · 15% · 20% | 55% · 20% · 30% |

  FSRCNNX sharpens less than the other engines: its network already sharpens hard edges, and more sharpening would add visible halos.

  You can still fine-tune the sliders afterwards. Presets and imports keep their own values.
- **Optional access to all websites.** Setup and Settings → Websites can let Chrome grant WebScaly access to all websites once, so turning WebScaly on for a website needs no further Chrome prompt. Nothing changes until you choose it, and WebScaly still runs only on websites you turn on.
- **Settings → Getting started** was replaced by Setup.

## Upgrade to 0.5.0

No new permissions and no settings changes; profiles, approvals and presets are kept. Let the store update, or reload the unpacked `dist` extension, then refresh video tabs. Two behaviours are new: a tab left in the background for 60 s releases its graphics pipeline and shows the original video briefly when you return, and copy-protected video shows a neutral "Protected" status instead of an error.

## Upgrade to 0.4.1

0.4.1 is a reliability update with no new permissions and no settings changes. Reload the unpacked `dist` extension (or let the store update) and refresh video tabs. Existing profiles, approvals and presets are kept. If you disable and re-enable WebScaly, refresh open video tabs so the player attaches again.

## Upgrade to 0.4.0

Reload the unpacked `dist` extension in Chrome and refresh video tabs. Store installations update automatically. No new permissions are requested.

Existing profiles, approvals and presets carry over. New picture settings start neutral (deband 0, colour 0, skip-above off, adaptive performance on), so the picture changes only through the improved scaler and sharpening. Sharpening, denoise and deband now apply to every engine; lower them on a profile if a neural engine looks too crisp. Quality now chooses the upscaling filter for every engine.

Imports merge into existing profiles by default and never grant access; replacing everything is a separate, confirmed choice. Settings links that use the old section names (Video Enhancement, Site Profiles, Advanced) still open the matching section.

## Upgrade to 0.3.0

Configuration version 1 is migrated once to version 2: enhancement values, profiles, approvals and presets remain; retired settings are discarded; Controls, Compare and HUD become false. The old motion-generation feature and its separate build were removed.
