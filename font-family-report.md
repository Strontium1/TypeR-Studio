# Windows groups installed font styles differently from imported files

## Reproduction

1. Install all four CCTheStoryEnds faces in Windows before launching TypeR Studio.
2. Open an image, activate the Type tool and search for `CCTheStoryEnds`.
3. Select the Italic row and open the style dropdown. It contains only Italic.
4. In a separate profile, load the same four OTF files directly into TypeR. They appear as one family with four styles.

I expect the same family and style options in both cases. Here is the installed-font enumeration observed on Windows with Electron 45.2.1. All four files declare **CCTheStoryEnds** as their typographic family.

| PostScript name | Family from Chromium | Style in the file |
| --- | --- | --- |
| CCTheStoryEnds-Regular | CCTheStoryEnds Regular | Regular |
| CCTheStoryEnds-Italic | CCTheStoryEnds Italic | Italic |
| CCTheStoryEnds-Outline | CCTheStoryEnds Outline | Outline |
| CCTheStoryEnds-OutlineIta | CCTheStoryEnds Outline | Outline Italic |

A family name from [Chromium on Windows](https://github.com/chromium/chromium/blob/main/content/browser/font_access/font_enumeration_data_source_win.cc#L82-L164) can differ from the family intended for a typographic picker. The [OpenType naming table](https://learn.microsoft.com/en-us/typography/opentype/spec/name#name-ids) defines IDs 16 and 17 for typographic family and style, falling back independently to IDs 1 and 2. ID 1 alone gives two groups for these four files. Chromium returned three.

## Where the behavior came from

The earliest matching code is the **first TypeR web release**. I found no earlier working web picker in this repository. The history explains why the split occurs with today's Windows data. It cannot establish what an older Chromium version would have returned on the same machine.

| Upstream revision | Evidence |
| --- | --- |
| [ca59553 · Oct 30](https://github.com/ScanR/TypeR-Studio/blob/ca595530991b7095ac1c4705463092349415c01f/web/fonts.js#L96-L143) | Installed faces copy `entry.family`. Imported files already prefer IDs 16/17. The [original picker](https://github.com/ScanR/TypeR-Studio/blob/ca595530991b7095ac1c4705463092349415c01f/web/app.js#L593-L658) groups by exact family equality. |
| [eaffa40 · Nov 2](https://github.com/ScanR/TypeR-Studio/blob/eaffa40102604001dc43a0f5474d720ac48ee2b3/desktop/src/main.js#L275-L279) | The first Electron shell grants local font access. The existing restoration path can now enumerate installed fonts automatically. |
| [e8607eb · Nov 11](https://github.com/ScanR/TypeR-Studio/commit/e8607ebbad25012db9f6bc82f24b2472b5b496f5) | When selecting PSD text, the style control prefers the family in the catalog. This exposes existing split labels in that context. Its parent already produces three families. |
| [4b214b3 · Dec 7](https://github.com/ScanR/TypeR-Studio/blob/4b214b34795243fd6f14220af900bc58872e1dda/web/app.js#L4323-L4337) | The faster picker still uses the exact family string as the grouping key. |

I replayed the four captured Windows entries through `web/fonts.js` at ca59553, eaffa40, 2c0c3dc, 78a9516, e8607eb, 4a96f40, 701f11e, 4b214b3, 59be528 and 7c712ae. All ten returned the same three groups. These were source-level checks. In separate Electron runs I opened the actual menus at the upstream base 67f5365, upstream main 59be528 and [PR #10](https://github.com/ScanR/TypeR-Studio/pull/10) at 7c712ae. All three showed the split. Importing the files directly produced one family on all three.

## Proposed change

After editor boot the Windows desktop app reads the name tables in its system and per-user font directories in the background. It matches the file's PostScript name to an enumerated face and checks the full name when present. The UI uses the resulting labels in the Type, Character, SFX and replacement pickers. Old family labels remain searchable and unambiguous favorites follow the new family.

The original face records still drive loading, drawing and PSD export. Imported faces retain priority. Files outside those directories, unreadable files, conflicting identifiers and ambiguous groupings can retain their Windows labels. The first picker opened before the scan finishes can briefly show the original groups. Unchanged metadata is reused within the desktop process. The reader does not persist font binaries or send file paths to the renderer. Browser-only sessions and other platforms keep their existing behavior.

## Verification on Windows

I ran the desktop source in isolated Electron profiles using the installed fonts. These checks used a branch from upstream `59be528` and a separate test copy with PR #10 applied.

| Check | Result |
| --- | --- |
| Font catalog | 3,093 installed faces and four built-ins. The ordered list of PostScript names, display names, families and styles retained the baseline SHA-256. |
| Family picker | 1,590 original family labels became 1,117 rows. 751 faces changed their displayed family. These are counts on one installation. |
| CCTheStoryEnds | One family. The Type tool selected all four styles. The SFX dropdown offered all four. |
| Related families | CCTheStoryBegins, CCTheStorySoFar and CCTheStorySoNear each grouped four faces. CCSummerFling and CCSummerFlingOutline stayed separate. |
| PSD round trip | I wrote four text layers to an in-memory PSD and reopened it with TypeR. All four original PostScript names matched exactly. |
| Background scan | In one launch per setup the group was visible 548 ms after editor boot on the independent branch and 511 ms after boot in the combined copy. These observations measure when the family became available. Total startup performance would require a separate benchmark. |

An initial test reload with unsaved layers timed out. I repeated the cached check before creating the test layers. The automated picker test uses name-only fixtures and a CSS alias so the test runs without the commercial fonts. It checks a preselected italic face, search by previous names, the favorites filter, removal of the inherited star, reload and unchanged face identities. The real-font checks above used the actual installed faces.

On the independent branch, 145 font-name checks and five reader tests passed. The symlink test was skipped because this Windows account could not create a symbolic link. The Electron picker test passed.

In the combined test copy, 155 font-name checks, 15 cache tests, five reader tests, the picker test and six Windows recovery checks passed. The same symlink case was skipped. I also held back the live Chromium result during a warm reload. The picker showed all four styles before I released the query.

To repeat the automated checks from the repository root with desktop dependencies installed on Windows, run

```sh
node scripts/test-font-names.js
node --test desktop/scripts/test-font-family-names.js
node desktop/scripts/build-content.js
node desktop/scripts/test-font-families.js
```
