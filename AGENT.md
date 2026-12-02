# Local TypeR Studio maintenance

## Local manga text detection

`feat/local-manga-text-detection` contains the chapter, Generative Fill, TXT sync,
and furigana gap fixes, and replaces Temizle with the offline Comic Text Detector.
Build content with `npm run content -- --regular-install` for the usual
installation and profile. Use `npm run content` for the standalone test build.
See [LOCAL-TEXT-DETECTION.md](LOCAL-TEXT-DETECTION.md) for setup and verification.

## Batch Save: Prepare CLRD

`feat/batch-save-clrd-action` adds **Prepare CLRD** to the Batch Save Action dropdown
without changing recorded Actions. It requires PSD/PSB and processes detached copies:
the normal white-backed flatten becomes `Base Image`, with an empty `CLRD` group above it.
Text detection runs locally on the flattened pixels and applies the standard Detect Text
margin. The group mask reveals the detected areas without altering `Base Image`. An empty
detection leaves the group unmasked; a detector failure does the same and reports the page.
Additional flat formats can be exported in the same batch.

Run `node scripts/test-text-mask-e2e.js` from `desktop` after `npm run content` to check
the action with synthetic lettering and an isolated profile.

## Startup page navigation loop

The editor and script panel persist their starting pages independently. If the panel
requests a stale chapter page while a different page with unsaved work is restored,
Auto close PSD must not take that restored page out of the editor. Also, a script
auto-close prompt must not activate the old page just to ask about saving: document
activation drives panel navigation and can start a feedback loop. Ordinary Close
can still activate the document it is closing.

Run `node scripts/test-startup-page-loop.js` from `desktop` after `npm run content`.
The regression uses synthetic PSDs and an isolated profile with conflicting saved
editor and panel positions. Keep using a throwaway profile for startup tests.

## Text detection channel repair (2026-11-17)

`fix/text-detection-furigana-gaps` branches from `feat/txt-script-sync` and
retains the preceding local changes. `web/textmask.js` adds `bridge`: a local
postprocess that closes narrow channels bounded by detected text on both sides.
It checks local run widths, sustained support along the writing direction,
and long dark strokes inside the channel, supporting vertical and horizontal
writing. It does not expand the outer contour or infer isolated missing text.
Single-page detection and batch removal/review apply it before the existing
margin. Original service masks remain the cores used for background separation.

Detect Text still sends a flattened page image to Temizle. This change does not
replace the remote model or make detection offline. With the user's explicit
approval, the rendered Chapter 13 `008.psd` was sent once to the normal service;
the returned mask reproduced the reported channels. Applying the new algorithm
to that saved reply closed the channels in the example. Full-page visual review
of the added selection found additions only between those text columns. The
source PSD was opened read-only through a File copy and never saved or changed.

Validation: 24 focused tests passed (six bridge tests plus the 18 page handle and
auto-close tests), along with syntax and diff checks. The source and packaged
app passed `node scripts/test-text-mask-e2e.js` from `desktop` (optional executable
argument). This uses synthetic images and intercepted service replies, checking
the real Detect Text command and batch review with isolated temporary profiles;
it does not contact the detector or generate fills. Run after `npm run content`.

Initial separate test build: `desktop/dist/text-detection-furigana-gaps/win-unpacked`.
Its official `resources/app-update.yml` was copied unchanged from the normal
installation. No installation, real-profile changes, or publication was done.
At that point the normal installed app remained the preceding TXT-sync build;
the subsequent installation is recorded below. Local visual
comparison: `desktop/dist/text-audit-comparison.png` (before left, after right,
blue selection overlay). The build/test data under dist are not source fixtures.

This file documents this Windows checkout and installation. Keep these changes local:
the user chose not to open a PR or maintain a public fork. Do not push or publish
unless explicitly requested. Never edit or replace the user's manga pages for testing.

## Repository and branches

Repository: `D:\Software\TypeR-Studio`.
Upstream remote: `origin`, `https://github.com/ScanR/TypeR-Studio.git`.
Default upstream branch: `origin/main`.

Snapshot on 2026-11-14: **2 local branches**:

| Local branch | Purpose / snapshot tip |
| --- | --- |
| `main` | Local upstream baseline, `407a97e`; tracks `origin/main`. |
| `fix/chapter-page-save-handles` | Active branch for page saving, auto-close, and last-session chapter restoration. |

The Generative Fill controls work continues on `feat/genfill-alignment-toggle`,
branched from `fix/chapter-page-save-handles` at `3eb6d94` on 2026-11-16. It retains
all four local page/session fixes. The branch table above remains a historical snapshot.

There are **3 cached remote-tracking branches**: `origin/main`,
`origin/feat/whats-new-highlights`, and `origin/text-masking-and-stuff`.
`origin/HEAD -> origin/main` is a symbolic reference, not another branch.
These are the locally cached references, not a fresh inventory from GitHub.
Recheck with `git branch -vv` and `git branch -r`.

## Local fixes to retain

1. `b09ba2c` — **Save destination for chapter pages**.
   `web/app.js` registers each chapter file's writable handle in `setPages` via
   `ops.rememberHandle`. The panel receives File copies and needs that registry
   when it opens subsequent pages. Without it, Save falls back to Save As.
   Regression checks: `desktop/scripts/test-page-handles.js`.
2. `28f7739` — **Auto close PSD during script page changes**.
   `web/photoshop.js` honors `openFile(path, autoClose)`. Only after the next page
   opens successfully, it closes the previous page through
   `window.TypeRApp.closeDoc`, respecting pending saves and unsaved-change prompts.
   Cancelled/failed saves keep the old page open. The newly opened page remains
   selected. The flag is also forwarded after session restoration.
   Regression checks: `desktop/scripts/test-page-auto-close.js`.
3. **Remember only the last chapter selection**.
   `web/session.js` stores one ordered list of names and file handles in the
   separate `typer-web-chapter` IndexedDB database, plus the last active page name.
   It never stores File blobs or PSD pixels for unopened pages. `web/app.js`
   restores that list before the panel starts; `web/photoshop.js` resolves a
   requested page lazily from its handle after open-document restoration finishes.
   Both Choose a Folder and Sync PSD replace the saved selection; unlink clears
   it. Unsaved document snapshots retain priority over files on disk. If there
   are no open snapshots, only the last page is reopened. Lost access requires
   reconnecting the folder/files. Existing document database schema stays at v1
   for compatibility with official builds.
   Multi-launch checks: `desktop/scripts/test-chapter-session.js`.
4. **Keep writable handles after saving and automatically closing a page**.
   A PSD write changes the file's size/date fingerprint. `fileWritten` must
   register the newly written File with `doc.handle`, and `openBlob` must register
   fresh File/handle pairs. Otherwise, returning to a saved page after Auto close
   loses its handle and Save falls back to Save As. This was reproduced in the
   installed app on 2026-11-15 without needing rapid switching. Regression coverage
   includes repeated Save/auto-close/panel-reopen cycles in both test scripts.

Commit hashes will change after rebasing. Identify patches by purpose and diff,
not by assuming these hashes are permanent. Keep fixes in separate commits.

### Generative Fill alignment control (2026-11-16)

Settings > Generative Fill adds **Align generated results**, enabled by default
for existing profiles. Its saved `alignResult` setting follows each queued job.
Turning it off bypasses the registration search and alignment worker. Turning
both it and **Match the page's tones** off also bypasses histogram/level and
boundary brightness correction. Returned pixels still fit the source crop and
are clipped to the selection. Other toggle combinations retain prior behavior.
This step does not change blank-prompt background classification or model prompts.

Regression check: `node scripts/test-generative-controls-e2e.js` from `desktop`,
after `npm run content`. An optional executable-path argument checks a packaged
build. It uses synthetic generation and a separate temporary profile, verifies
settings persistence, exact returned colors and placement with both switches off,
unchanged pixels outside the selection, and existing alignment when re-enabled.

The source and packaged Windows app passed this check, and all 58 focused tests
(levels, Adobe transport/credits, page handles and auto-close) passed. The tested
build is `desktop/dist/genfill-alignment-toggle/win-unpacked/TypeR Studio.exe`.
Its `resources/app-update.yml` was copied unchanged from the normal installation
to retain the official updater configuration.

On 2026-11-16 the branch was rebuilt and installed into the normal app directory
at the user's request. The installed executable and `app.asar` matched the build,
and the official updater configuration remained identical. The installed app
passed the same isolated controls/pixel-preservation test; no real generation
was performed. The previous installation is backed up at
`desktop/dist/local-backups/2026-11-16-before-genfill-alignment-toggle-011530327/typer-studio`.

## Installed app and updates

### TXT script sync (2026-11-16; original read-only version)

`feat/txt-script-sync` branches from `feat/genfill-alignment-toggle` and retains
the page/session and Generative Fill fixes. `web/script-sync.js` adds a **Sync TXT**
button alongside the panel's PSD link. Choose `en.txt` or any `.txt` script for
the active tab; saved changes are read once per second while that tab is active.
The source is never written. Each tab/profile has its own handle and last imported
text in the separate `typer-script-sources` IndexedDB database. Links survive
panel reloads and app restarts. Changes made in TypeR pause syncing; **Reload from
file** explicitly replaces those changes. Missing files and lost permissions
pause safely. **Disconnect** preserves the script and clears its persistent link.

The shipped panel has no source in this checkout. A single guarded store adapter
in `web/panel/modern.index.js` calls `window.__typerWeb.connectScriptStore(i)`
from its provider's layout effect, returning its cleanup. All feature logic
lives in readable `web/script-sync.js`; `bridge.js` connects it. When replacing
the upstream panel bundle, port this small adapter to the actual store provider
and rerun the integration check. Do not patch the bundle via broad replacements.

Run `node scripts/test-script-sync.js` from `desktop` after `npm run content`.
An optional executable path checks packaged/installed builds. It uses temporary
TXT files, real local file handles, the real panel reducer, and a separate profile.
It checks UTF-8 BOM/CRLF import, live edits, selected-line preservation, protection
of panel edits, tab isolation, restart restoration, atomic saves, picker cancellation,
missing-file recovery, disconnect persistence, and no writes to the source file.
Never use the user's manga files or real profile for these tests.

The source, packaged Windows build, and installed executable passed the TXT
sync integration check with isolated profiles and temporary files.
The 18 page-handle/auto-close tests and packaged chapter-session and synthetic
Generative Fill integration checks also passed. The build is
`desktop/dist/txt-script-sync/win-unpacked`. It was installed over the normal
installation on 2026-11-16; executable and `app.asar` hashes match, and official
`app-update.yml` is unchanged. Previous installation backup:
`desktop/dist/local-backups/2026-11-16-before-txt-sync-070850966/typer-studio`.

Installed directory:
`C:\Users\AKBAR\AppData\Local\Programs\typer-studio`.
Executable: `TypeR Studio.exe`.

The first two fixes were installed on 2026-11-14; last-session restoration was
added on 2026-11-15. Its
version remains `0.1.4`; the version number alone does not prove the fixes are
installed. Verify packaged content or behavior.

**Official automatic updates must remain enabled**, per the user's explicit
choice. They may replace the local fixes. When the user requests a refresh,
fetch upstream, rebase this branch, rebuild, and reinstall. Do not introduce an
update blocker, notification-only mode, alternate feed, version inflation, or
`TYPER_NO_UPDATE=1` for the normal installed app. That environment flag is fine
for isolated tests only. Preserve the official `resources/app-update.yml` feed.

Launch the app through its normal executable or shortcut. Generative Fill uses
its standard prompt behavior; do not add prompt injection or custom launch wrappers.

Do not delete or reset the real profile under
`C:\Users\AKBAR\AppData\Roaming\TypeR Studio` or the app's other user data.
Do not disable or clear signed content updates merely to pin a local build.

Backup of the installation immediately before the two fixes were installed:
`D:\Software\TypeR-Studio\desktop\dist\local-backups\2026-11-14-before-page-fixes\typer-studio`.
Other backups already existed; preserve them.
The installation before last-session restoration is backed up at
`D:\Software\TypeR-Studio\desktop\dist\local-backups\2026-11-15-before-chapter-session\typer-studio`.
The installation before the save-fingerprint fix is backed up at
`D:\Software\TypeR-Studio\desktop\dist\local-backups\2026-11-15-before-save-fingerprint-fix\typer-studio`.

## Fetch and rebase

Run in PowerShell. Stop on any failed Git command; do not run subsequent steps
against a failed rebase or a dirty working tree.

```powershell
Set-Location -LiteralPath 'D:\Software\TypeR-Studio'
git status --short
git branch -vv
git remote -v
```

If there are uncommitted changes, inspect them and preserve them in an appropriate
commit or explicitly managed stash before continuing. Never discard them.

```powershell
git fetch --prune origin
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed' }
git log --oneline HEAD..origin/main
git log --oneline origin/main..HEAD
git rebase --no-update-refs origin/main
if ($LASTEXITCODE -ne 0) { throw 'Resolve or abort the rebase before proceeding' }
```

Rebasing directly onto `origin/main` does not require moving the local `main`.
Rebase only the active fix branch as part of this workflow.

Compare the active branch against the other local fix branches by patch and
verify the resulting executable. A signed content download can take precedence
over the installed app's bundled files. When fixes appear to disappear, compare
the bundled manifest and the content selected by the regular profile before
reapplying patches.

For conflicts, inspect both implementations, retain upstream improvements, and
preserve the intended local behavior. Stage only resolved files and run
`git rebase --continue`. Use `git rebase --abort` to return to the starting state
if necessary. Skip a commit only after confirming its entire change is already
provided upstream. If upstream has fixed a bug, remove the redundant patch and
keep meaningful regression coverage. The tests extract actual source functions;
upstream renaming/refactoring can require updating their extraction boundaries.

Review `git diff origin/main...HEAD` and update this document's state as needed.
Do not force-push: this is a local workflow.

## Validate and rebuild Windows x64

Save the user's work and close the real app before replacing installed files.
Build and test first; do not force-kill a session containing unsaved work.

```powershell
Set-Location -LiteralPath 'D:\Software\TypeR-Studio'
node --test desktop/scripts/test-page-auto-close.js desktop/scripts/test-page-handles.js
if ($LASTEXITCODE -ne 0) { throw 'Regression tests failed' }
node --check web/app.js
if ($LASTEXITCODE -ne 0) { throw 'app.js syntax check failed' }
node --check web/photoshop.js
if ($LASTEXITCODE -ne 0) { throw 'photoshop.js syntax check failed' }
git diff --check
if ($LASTEXITCODE -ne 0) { throw 'Diff check failed' }
Set-Location -LiteralPath 'D:\Software\TypeR-Studio\desktop'
npm run content
if ($LASTEXITCODE -ne 0) { throw 'Content build failed' }
node scripts/test-chapter-session.js
if ($LASTEXITCODE -ne 0) { throw 'Chapter restart checks failed' }
node node_modules/electron-builder/out/cli/cli.js --win --x64 --dir --publish never '--config.directories.output=dist/local-page-fixes'
if ($LASTEXITCODE -ne 0) { throw 'Windows packaging failed' }
```

If upstream changed dependencies, review `package.json` and its lockfile and
install the locked dependencies (normally `npm ci` in `desktop`) before building.
Do not upgrade dependencies arbitrarily. Required Electron/build downloads may
need network approval. Keep the output-option argument quoted in PowerShell;
the unquoted shorthand `-c.directories.output=...` failed in this environment.
`--publish never` is intentional: do not sign or publish a web update, or run
`publish-web`, for this local installation.

Packaged output:
`D:\Software\TypeR-Studio\desktop\dist\local-page-fixes\win-unpacked`.
Keep ordinary official update configuration intact. No local-build marker or
updater changes are needed for this workflow.

## Back up and install the tested build

These commands copy the packaged build over the existing installation while
preserving unrelated files. Files outside the
workspace, including this install directory, may require sandbox approval.

```powershell
$installRoot = 'C:\Users\AKBAR\AppData\Local\Programs\typer-studio'
$buildRoot = 'D:\Software\TypeR-Studio\desktop\dist\local-page-fixes\win-unpacked'
$backupRoot = Join-Path 'D:\Software\TypeR-Studio\desktop\dist\local-backups' (Get-Date -Format 'yyyyMMdd-HHmmssfff')
if (@(Get-Process -Name 'TypeR Studio' -ErrorAction SilentlyContinue).Count) {
    throw 'Save your work and close TypeR Studio first'
}
if (-not (Test-Path -LiteralPath (Join-Path $buildRoot 'resources\app.asar'))) {
    throw 'Packaged app is missing'
}
if (Test-Path -LiteralPath $backupRoot) { throw 'Backup destination already exists' }
New-Item -ItemType Directory -Path $backupRoot -ErrorAction Stop | Out-Null
Copy-Item -LiteralPath $installRoot -Destination $backupRoot -Recurse -ErrorAction Stop
Get-ChildItem -LiteralPath $buildRoot -ErrorAction Stop | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $installRoot -Recurse -Force -ErrorAction Stop
}
if ((Get-FileHash -LiteralPath (Join-Path $installRoot 'resources\app.asar')).Hash -ne
    (Get-FileHash -LiteralPath (Join-Path $buildRoot 'resources\app.asar')).Hash) {
    throw 'Installed package does not match the build'
}
```

If a future Electron upgrade requires removing obsolete installation files,
review the exact paths and preserve unrelated user files first. Never recursively
delete or move a computed directory without checking its resolved absolute path.

## Live verification and delivery

Use a separate profile and temporary PSDs for automated checks, never the real
profile or working manga. In isolated launches use `TYPER_TEST=1`,
`TYPER_TEST_API=1`, `TYPER_USER_DATA=<temporary profile>`, and `TYPER_NO_UPDATE=1`.
Do not set these globally or persist them in the normal launcher.

For the broad `desktop/scripts/test-e2e.js` suite on Windows, set both `TMP`
and `TEMP` for the test process to an existing ignored build directory outside
the system temp folder. Chromium can open the suite's PSD from system temp but
refuse to write it back. Using a fixture directory under `desktop/dist` lets
the native open, Save and Photoshop handoff checks exercise writable files.

Before and after installation, verify:

- A multi-page folder opens; a later page opened by the panel retains a real
  writable file handle, and Save writes over that same PSD without Save As.
- With Auto close PSD on, a script-driven page change closes the saved previous
  page; with it off, the old page stays open.
- Unsaved work gets the existing close/save handling. Cancellation or a failed
  save retains the old document; a failed next-page open does not close it.
- Official updater feed and automatic download/install behavior remain enabled.
- After a restart, the previous chapter list returns without loading unopened
  PSDs. Script navigation and Save still work. Sync PSD replaces the record and
  unlink clears it across restarts. Preserve unsaved document snapshots.

Run `node scripts/test-chapter-session.js '<installed executable path>'` from
`desktop` to repeat the multi-launch checks on the installed package. This script
creates and removes its own temporary PSDs/profile under `desktop/dist`; it never
uses the user's real profile. Its checks include retained unsaved work, lazy file
access, original-file saving, Sync PSD replacement, last-page reopening without
document snapshots, and unlinking across restarts.

On 2026-11-14, all **14 focused tests passed**. A packaged-app smoke test passed
both before and after installation using real temporary PSDs and file handles:
startup, auto-close enabled, Save overwriting the original PSD, and auto-close
disabled. Unsaved-choice cases were covered by isolated handler tests, not by
clicking every live dialog. Repeat checks appropriate to any new upstream changes.

On 2026-11-15, **17 focused tests passed** with the lazy chapter-source cases.
The multi-launch checks passed on the source app, packaged Windows build, and
installed executable, each using a separate test profile and temporary PSDs.
They verified no unopened chapter Files were loaded during restoration, and
only the requested file's handle was read when navigating to an unopened page.
The subsequent save-fingerprint regression brings the focused count to **18**;
the integration test now performs six Save/auto-close/page-return cycles before
checking restart behavior. Re-run these cycles when changing handle lookup.

The previous smoke helper and its temporary profile are ignored build artifacts
under `desktop/dist/local-page-fixes`, not durable source dependencies. Do not
assume they survive packaging or cleanup. Distinguish isolated test results from
the user's normal-session confirmation when reporting completion.

Report the branch and commits, build/install outcome, verification performed,
backup location, and whether any work remains. Keep Git commits local and leave
the working tree clean after authorized changes are committed.

## Upstream refresh on 2026-11-15

Rebased `fix/chapter-page-save-handles` onto upstream `c18f184` (42 new upstream
commits since `407a97e`).
Two conflicts in `web/app.js` were resolved by keeping upstream's raw/PSD page
deduplication together with local writable-handle registration and lazy chapter
restoration. All four local behavior fixes remain. The auto-close test extraction
now matches upstream's optional `batch` argument on `closeDoc`.

The 18 focused tests, syntax checks, source and packaged chapter restart tests,
and packaged smoke checks passed. An old smoke helper initially waited on its
reused profile; giving each smoke run a new temporary profile resolved that.
The Windows x64 build was copied over the existing installation with the official
`app-update.yml` preserved byte for byte. Installation backup:
`desktop/dist/local-backups/2026-11-15-upstream-231725672/typer-studio`.
The installed executable also passed the chapter restart suite and smoke checks
for startup, original PSD saving, and auto-close enabled/disabled, using isolated
profiles and temporary PSDs.

## Two-way TXT sync (2026-11-17)

`feat/txt-script-sync` now supports optional per-tab write-back. Open the TXT
sync menu and select **Enable two-way sync** to grant read/write permission.
Existing and newly selected links begin read-only until enabled. The setting
survives restarts. Active-tab edits save on the one-second polling cycle;
**TXT pending** indicates changes waiting to save. Wait for the filename to
return before closing the app or leaving the tab if immediate disk persistence
is needed. Inactive tabs resume syncing when selected.

The last common text is compared with both the file and panel. If both changed
to different text, syncing pauses without replacing either copy. **Reload from
file** keeps the file; **Save TypeR to file** explicitly keeps the panel text.
The latter is also available for a one-off save in read-only mode. UTF-8 BOM
and newline conventions are retained; invalid UTF-8 pauses instead of being
silently rewritten. Writes use a temporary writable stream and recheck the file,
tab, link, and panel text before commit. External edits during writing abort
the write; write/permission failures pause and preserve the panel text.

The expanded `desktop/scripts/test-script-sync.js` integration suite passed on
the packaged app using real temporary files and isolated profiles.
It covers write-back, BOM/CRLF preservation, conflict resolution in both
directions, external edits and tab switches during a held real write, refused
writes and retry, two-way persistence across restart, and previous import,
atomic replacement, tab isolation, missing-file, and disconnect checks.
The 18 page-handle/auto-close regression tests and syntax/diff checks passed.

Initial build: `desktop/dist/txt-two-way-sync/win-unpacked`. Installed with
matching executable/app.asar hashes and the official updater config unchanged.
Backup: `desktop/dist/local-backups/2026-11-17-before-txt-two-way-210726803/typer-studio`.
The user subsequently requested a fresh upstream rebase/rebuild; see the next
refresh entry for its final state.

## Upstream refresh and two-way TXT installation (2026-11-17)

Fetched `origin` again and rebased `feat/txt-script-sync` onto `43de3d1`, with no
conflicts. This includes upstream's fixed-box last-line visibility and updated
Sharp/Faux Bold/stroke/black-text-opacity rendering. All ten local commits were
retained; two-way TXT sync is now `aae6f69`.

The 18 page-handle/auto-close tests, syntax checks, and diff checks passed after
rebasing. The rebuilt Windows package passed the full TXT sync and chapter
restoration suites, plus synthetic Generative Fill controls/pixel-preservation
checks. The installed app subsequently passed the full TXT sync and chapter
restoration suites, using isolated profiles and temporary files throughout.
No real provider generation or visual comparison against Photoshop was done.

Build: `desktop/dist/txt-two-way-sync/win-unpacked`. Installed executable and
`resources/app.asar` hashes match this build. The official `app-update.yml` is
byte-for-byte unchanged and automatic updates remain enabled. Installation
backup: `desktop/dist/local-backups/2026-11-17-before-upstream-two-way-211037466/typer-studio`.
The real app was closed by the user before installation; no user profile or
working manga files were used in tests. No commits were pushed or published.

## Text detection branch refresh and installation (2026-11-17)

At the user's request, fetched upstream and rebased
`fix/text-detection-furigana-gaps` onto `origin/main`. Upstream remained at
`43de3d1`, so the branch was already up to date and no commits changed. The
algorithm remains `b609ca4`; all earlier page/session, Generative Fill, and
two-way TXT sync changes remain.

Rebuilt Windows x64 at
`desktop/dist/text-detection-furigana-gaps-refreshed/win-unpacked`.
All 24 focused tests and syntax/diff checks passed. The packaged build passed
the text detection and batch review, full two-way TXT sync, chapter restoration,
and synthetic Generative Fill controls suites. The installed app then passed
the text detection/batch review, full TXT sync, and chapter restoration suites.
All integration checks used isolated profiles and temporary/synthetic files;
no new real-page upload or paid generation was performed during this refresh.

Installed into the normal TypeR directory after verifying the real app was
closed. Installed executable and app.asar hashes match the tested build.
Official app-update.yml is byte-for-byte unchanged; automatic download/install
remain enabled. The real user profile and manga files were not modified.
Installation backup:
`desktop/dist/local-backups/2026-11-17-before-text-gap-refresh-232458476/typer-studio`.
No changes were pushed or published.

## TypeR 0.1.6 upstream refresh (2026-11-19)

`main` advanced to `a35fc10` and all five working branches were rebased as a
stack. The pre-refresh tips are tagged under
`typeR-before-upstream-20261119-000247367/`. The installed build comes from
`feat/local-manga-text-detection` at `ffb9791`.

The chapter patches retain lazy restore and writable Save handles alongside
upstream's same-name page handling and Flow controls. The new panel bundle
carries the TXT store hook. The Windows x64 regular package is at
`desktop/dist/upstream-a35fc10-regular/win-unpacked`, with content
`3f93f89f0a86e535`.

All 64 focused tests passed. The package passed chapter restoration, two-way TXT,
offline WebGPU text detection, and synthetic Generative Fill controls. The
installed executable passed the chapter, TXT, and offline text detection suites
using isolated profiles. An isolated profile with cached official content
selected the bundled refresh and checked the signed update feed.

The installed executable and archive match the tested package. The official
update feed is byte-for-byte identical to the prior installation. The rollback
copy is at `desktop/dist/local-backups/2026-11-19-001525563-before-0.1.6-refresh/typer-studio`.

## Live Windows rebuild (2026-11-20)

`origin/main` stayed at `a35fc10` when the `v0.1.6` tag was fetched. All eight
working branches already descended from that tip; no branch history was rewritten.
The regular Windows build uses `fix/startup-page-navigation-loop` at `dcb178f`
(content `045ff14cce31a9f6`), including PSD color modes and Prepare CLRD.

The package is at `desktop/dist/startup-page-navigation-regular/win-unpacked`.
It passed the restart loop, chapter session, offline detection/Batch Save,
detached CLRD, and PSD color-mode integration tests. Only the executable and
`resources/app.asar` differed from the existing installation. They were copied
and hash-verified; the official updater configuration and real profile were left
untouched. The installed executable passed the startup-loop regression in an
isolated profile. The full rollback copy is at
`desktop/dist/local-backups/2026-11-20-143133606-before-startup-page-navigation/typer-studio`.

## TypeR 0.1.7 upstream refresh (2026-11-22)

Rebased only `fix/startup-page-navigation-loop` onto `origin/main` at `0de8ba3`.
All 22 local patches reapplied unchanged; the other local branches were not moved.
The regular Windows x64 package is at
`desktop/dist/upstream-v0.1.7-regular/win-unpacked` (content `baae4a94c648754d`).

All 70 focused tests passed. The package passed the startup-loop, chapter
session, two-way TXT, PSD color mode, detached CLRD, offline text detection and
Batch Save, and synthetic Generative Fill controls checks. The installed
executable and `resources/app.asar` match the package; the installed executable
also passed the startup-loop check in an isolated profile. The official update
feed and real profile were left untouched. The prior installation is at
`desktop/dist/local-backups/2026-11-22-105211804-before-v0.1.7-refresh/typer-studio`.

## Regular installation refresh (2026-11-25)

Rebased all 18 commits of `feat/local-manga-text-detection` onto `898d0f3`.
The previous tip is `backup/local-text-before-898d0f3`. The only conflict was
in `web/panel/modern.index.js`: the upstream provider still had the same store
interface, so the existing one-line TXT sync hook was reapplied there.

Installed the Windows x64 regular build from source tip `e7d98a2`, content
`e2222da343629543`, under the usual install path. Build directory:
`desktop/dist/upstream-898d0f3-regular/win-unpacked`. Rollback directory:
`desktop/dist/local-backups/20261125-165255685-before-898d0f3/typer-studio`.
The installed executable and app archive matched the tested package by SHA-256;
the official updater configuration matched the backup. All 64 focused tests
passed. Both the package and installed executable passed two-way TXT sync,
chapter restore and original-file saving, and offline WebGPU detection and batch
review using isolated profiles. The package also passed synthetic Generative
Fill controls tests.

## Solo spread regular rebuild (2026-12-02)

Fetched both remotes. Upstream remained at `a6ce7e7`; the regular branch already
included it. Integrated `feat/solo-page-spread` as `3154e4f` on
`local/regular-install`, retaining the regular build's lazy chapter restore and
writable page handles. The clean feature branch still stands on its own.

**Image > Join with Next Page…** in Solo saves a new PSD before replacing the
two active chapter entries. It keeps the source files and both script numbers.
Run `node scripts/test-solo-spread.js '<executable>'` from `desktop` for the
packaged or installed app using an isolated profile and synthetic PSDs.

The Windows x64 package is at `desktop/dist/solo-spread-regular/win-unpacked`,
content `509962d1897ee0b5`. All 36 focused tests passed. The package passed Solo
spreads, chapter session restoration, and the startup page-loop regression.
Both the package and installed executable passed Solo spreads and offline text
detection with Batch Save. Only the executable
and `resources/app.asar` needed replacement. Both match the package by SHA-256;
the official `resources/app-update.yml` is byte-for-byte unchanged.
Rollback: `desktop/dist/local-backups/20261202-135802900-before-solo-spread/typer-studio`.

## Selection-local text detection regular rebuild (2026-12-02)

Implemented Select > Text within an active selection on `feat/select-text-in-selection`
from `main` (`c4e3315`). The hosted test verified the uploaded crop, output placement
and clipping, whole-page fallback, empty results, and stale selections. Fetched both
remotes; `local/regular-install` already included the latest upstream tip `a6ce7e7`.
Integrated the feature as `04b365f`, with crop scaling for the offline detector.
See [LOCAL-TEXT-DETECTION.md](LOCAL-TEXT-DETECTION.md) for the patterned-bubble check.

The Windows x64 regular build is at `desktop/dist/select-text-in-selection-regular/win-unpacked`,
content `194f2c0bab1db276`. All 30 focused tests passed. The package and installed app
passed offline text detection, both patterned bubbles on page 009, Batch Save, and
chapter restoration and original-file Save. All 39 packaged files matched the
installation; `resources/app-update.yml` matched the backup. Rollback:
`desktop/dist/local-backups/20261202-172800151-before-select-text-in-selection/typer-studio`.
