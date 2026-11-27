# Refine a translation in TypeR Desktop

**Status, 2026-11-27.** The regular Windows installation contains the integrated Refine build through step 13, with upstream `3ea72f3` and the previously installed local fixes. The verified Windows x64 package has bundled content ID `f78e212380297abf`.

Highlight English in the script editor and click **Refine** beside Bold and Italic. Use the arrow beside **Refine** to choose the main Codex model and reasoning effort before running the review. Choices are saved per TypeR profile and used for later one-click reviews. The card shows the original and one suggestion. Type a follow-up, accept the suggestion as one undoable edit, or dismiss it. Each chapter has one active Codex conversation. **Start new chat** replaces that chapter's active conversation and keeps its earlier history available in Codex.

**The chapter owns the review workflow.** Codex follows the instructions applicable in the chapter directory, including inherited rules and closer overrides. Those files govern reviewer selection, reasoning effort, follow-ups, consensus, and any fallback when a reviewer is unavailable. TypeR supplies the passage, displays the outcome, and applies the user's accepted edit. Changing reviewers takes an instruction-file edit alone.

The picker uses Codex's model list and the effort levels supported by each model. **Codex default** uses the chapter's effective Codex configuration. A review or follow-up applies the selected options within the same chapter conversation.

### Compact Refine request

TypeR sends the selected English, mapped Japanese, relevant nearby English, raw page paths, and the paths and revisions of the current `AGENTS.md` hierarchy. Codex can reuse unchanged rules it has already read in the chat and read files when a revision changes or is missing from context. A raw page is available through `view_image` on demand. Follow-ups carry the current draft and reviewer chat IDs when relevant. TypeR keeps its local file and instruction checks before applying any accepted edit.

The Chapter 17 page 24 selection measured 26,252 bytes of request text with one image attachment before the change and 1,123 bytes with zero attachments afterward. This is a comparison of the submitted message, excluding chat history and files Codex might open later. Focused tests passed for changed and removed rules, raw page references, multi-section context, and follow-ups. The Windows package and installed executable passed the editor suite with simulated reviews.

Installed `desktop/dist/refine-compact-425ab7b-regular/win-unpacked` with all 40 package files verified and the official updater feed preserved. Installed archive SHA-256 is `145EDA25B7D3168794C4A80D7307D0223FA8247764C8755B808A8F9ED1F433A1`. Rollback backup is `desktop/dist/local-backups/20261127-105009581-before-refine-compact-prompt/typer-studio`.

## Background reviews and reviewer selection

**Status.** Background reviews, passage remapping, and Custom reviewer slots are in the regular Windows installation. A review stays with its originating script. Page navigation, returning to that tab, and wording edits outside the reviewed context can leave the suggestion eligible for Accept.

### Background review

Make the review a floating panel in the TypeR workspace. Drag it by its header. **Minimize** leaves a small **Refine** button that shows **Reviewing**, **Ready**, or **Failed**. Click it to restore the same panel, including the suggestion and any follow-up draft. Completion updates the status without taking focus, scrolling the script, or changing pages. **Dismiss** closes the panel and cancels an in-flight review.

Allow normal editor tools, saves, selections, and page and script-tab switches while the review runs. Keep one open review for the first release. If Refine is clicked with a review already open, restore that review and let the user decide whether to dismiss it. Show the originating script and page and provide **Go to selection**. **Accept** applies only in the originating script tab and only after TypeR can verify the original range against the current script.

### Reviewer options

Keep the one-click **Refine** button and put the reviewer controls under its arrow, next to the main model and reasoning effort. A **Reviewers** dropdown offers **Chapter rules** by default and **Custom** as an explicit choice. **Chapter rules** follows the current `AGENTS.md` hierarchy each turn, so editing those files can still change the roster. **Custom** supplies the reviewer models and count for the turn. Chapter instructions still govern source checks, style, and approval of the exact wording.

In **Custom**, each row is one Codex subagent. Selecting the last blank row adds another while supported. Clearing a row removes that reviewer. Repeated models are allowed, including the main model, and each filled row requires its own child chat and vote. Save the mode and choices per TypeR profile. Keep the existing main reasoning picker. Subagent effort follows any applicable per-model chapter rule, with the Codex default otherwise. Show the actual models and efforts in **Reviewer details**.

| Row | One independent reviewer | Three independent reviewers |
| --- | --- | --- |
| Main | 6.2 Sol | 6.2 Sol |
| Sub 1 | 6.2 Astra | 6.2 Astra |
| Sub 2 | Select subagent | 6 Luna |
| Sub 3 | | 6 Luna |
| Sub 4 | | Select subagent |

All blank rows in **Custom** request a main-only pass. Label it **No independent review**. If the chapter requires independent approval for an edit, show the suggestion with **Accept** disabled and explain what is required. Apply the chapter's consensus rule to the selected participants, counting the main editor once. A missing or rerouted selected reviewer leaves the Custom review incomplete. Offer a retry or let the user change the roster.

### Implementation checklist

- [x] **9. Make the panel draggable and minimizable.** The card is hosted in the TypeR workspace. Drag the header with the mouse or focus it and use the arrow keys. Minimize retains the in-flight review and unsent draft, and completion updates the restore button without changing keyboard focus. The disposable Windows Electron suite held a simulated response while it moved and resized the card, worked on the canvas, added a layer, typed in the script, and switched script tabs. It also verified error recovery and explicit cancellation.

  **Page navigation regression.** The previous check compared the script and image pages currently on screen with the page captured at selection time. Refine now validates the saved offsets against the original script and chapter binding independently of the viewport. The test used the real chapter pager to go from page 1 to 2, back to 1, then to 2 during a review. Accept updated exactly the original lines and one Undo restored them. A separate check kept Accept disabled after script edits and a script-tab switch. Run `node scripts/test-refine-e2e.js` from `desktop` after building content. The tests used disposable fixtures and simulated model replies.

- [x] **10. Keep the review tied to its original passage.** **Go to selection** returns to the originating script tab, scrolls to the reviewed line, and restores the highlight at its current offsets. Refine reuses the page and entry anchors, checks the full reviewed lines and the context supplied to Codex, and revalidates the current source, chapter link, instructions, and replacement before Accept. Changed target lines, changed reviewed context, or ambiguous mapping block the edit.

  The disposable Windows Electron test reviewed a later page while an edit on an earlier page autosaved. It switched to another script tab and returned both manually and via **Go to selection**. Accept applied the exact replacement at its shifted offsets and a single Undo restored the reviewed wording while preserving the unrelated edit in the editor and TXT. A separate check confirmed that changing the original wording blocked both the jump and Accept. The mapper checks also covered repeated wording, changed markers, changed adjacent context, and changes to the linked English file. The standalone TXT sync suite passed.

  The review prompt stays the same. Range anchors and local revalidation stay inside TypeR. A focused test verified that shifting the selected text leaves the submitted prompt identical. The prompt still uses selected wording, mapped Japanese, nearby context, raw paths, and `AGENTS.md` paths and revisions. Instruction contents and raw image attachments stay out of the request.
- [x] **11. Prove the custom roster with a disposable chapter.** The 2026-11-27 Windows test used the installed Codex CLI `0.172.0` app-server and native subagents. Each turn used a new stdio server and resumed the same read-only chapter chat. **Sol** ran at medium effort on all six parent turns.

  | Requested roster | Initial turn | Follow-up |
  | --- | --- | --- |
  | Sol alone | `gpt-6.2-sol`, zero child chats | Same chapter chat, zero child chats |
  | Sol + Astra | One `gpt-6.2-astra` child at medium | Same Astra chat, fresh vote |
  | Sol + Astra + two Lunas | Same Astra chat plus two new `gpt-6-luna` chats at high | Reused Astra and each Luna by its own chat ID, with a fresh vote from each |

  **Evidence.** The parent chat was `01a21d1b-a633-78a3-ba0f-00b6c5c07da8`. Astra used `01a21d1c-210f-7b71-86f3-f669ee189ba1`. Luna 1 used `01a21d1f-002b-70b0-9a46-c074e7baa8a6` and Luna 2 used `01a21d1f-14fb-77f0-8957-950c1169d7f1`. Each child reply matched the current slot receipt, root turn ID, and exact candidate. Saved turn contexts confirmed the model and effort for all six parent and eight child turns. The server emitted zero model reroutes. Three child reviewers worked on one turn. Larger rosters were outside this test. [App-server protocol](https://learn.chatgpt.com/docs/app-server)

  **Fixture setup.** The chapter's fallback was Terra at medium, and none of the explicit rosters ran Terra. The preliminary Sol turn completed alone, but the CLI's shell could not open the fixture instructions because the registered Core process lacked package identity. The roster test loaded the short synthetic rule once into the disposable chat and confirmed Sol could identify it on each turn. The TypeR prompt and application code were untouched.

  The four test chats were archived and the unchanged fixture was removed. The local probe and evidence are in `desktop/dist/verify-refine-rosters.cjs` and `desktop/dist/refine-roster-step11-evidence.json`. The preliminary file lookup result is in `desktop/dist/refine-roster-native-instructions-probe.json`.
- [x] **12. Add reviewer rows and verify each assignment.** **Refine options → Reviewers** defaults to **Chapter rules**. **Custom** saves the model rows per TypeR profile and uses only populated slots for the turn. Clearing a row leaves the other slot numbers intact. The coordinator checks the selected models against Codex's catalog and any configured limit. An empty Custom roster runs main-only. Unavailable saved choices are shown before sending.

  Custom verifies each row by slot, actual model, distinct child chat, current root turn, fresh receipt, and exact ballot. A follow-up targets the last verified chat for each unchanged row. New or changed rows require a new child. Chapter rules still govern approval. When a review is accepted, the custom tally records the editor once and each verified reviewer once.

  The disposable **`node scripts/test-refine-e2e.js --live-custom`** run selected Sol at medium and two Lunas at high through the real dropdowns. The initial review created Sub 1 `01a21d2e-6f8c-7cd1-930c-dc4e3d32b397` and Sub 2 `01a21d2e-80d8-7191-8657-210ede6f5df3`. Each returned a fresh vote in its own chat on follow-up in chapter chat `01a21d2d-fa6c-7843-9570-92b40ece7f54`. Their archived turn data confirmed the models and efforts. The CLI's file tools still reported the required fixture instruction revision inaccessible, so the editor left Accept disabled on both live turns. The controlled-response suite verified acceptance and Undo, and the focused checks rejected missing, swapped, wrong-model, stale, and wrong-wording ballots.

  The default prompt is unchanged. The Custom request adds the roster and the exact child reply fields, with child IDs only for rows being reused. The live requests were 1,338 and 1,580 UTF-8 bytes, including the synthetic passage and follow-up, with no copied instruction bodies or image attachments. The short fixture rules were seeded once for this test. Saved chat and per-slot evidence is in `desktop/dist/refine-step12-live-evidence.json`.
- [x] **13. Verify and install the Windows package.** Fetched upstream `3ea72f3`, advanced local `main` by fast-forward, and merged upstream and the Refine branch into `local/regular-install` in a separate worktree. Resolved the panel bundle conflict by reapplying the existing store adapter to the new upstream bundle. The integrated source includes the previous regular-install commit and every active local feature and fix branch.

  **Instruction read.** The inherited Codex host environment reproduced `registered Core process has no package identity` in a read-only CLI probe. The same probe read a disposable file under standalone settings. The Windows Refine harness now excludes the transient host's package and tool-routing identifiers for its test processes. App sandbox permissions, user settings, and the Refine prompt are unchanged. The packaged run checked the actual `AGENTS.md` on both turns using different markers present only in the file.

  **Live Accept.** Using the packaged executable and a disposable profile, two `gpt-6-luna` reviewers at high effort voted in separate child chats and each reused its own chat on follow-up. The parent used `gpt-6.2-sol` at medium. The live edit wrote `Morning!` → `Good morning.` to the TXT and recorded three approvals in the chat. One Undo restored the exact original UTF-8 BOM/CRLF bytes. The test archived the chats and removed its fixtures. Per-turn evidence is in `desktop/dist/refine-step13-live-evidence.json`.

  **Package checks.** All 99 applicable focused tests passed, with four optional Photoshop ATN checks skipped. The ATN fixture now supplies the Motion Blur distance required by the existing builder. The same regression suites passed before and after installation in disposable profiles. They cover Refine, chapter-chat persistence, two-way TXT sync, chapter restart and original Save destinations, startup page navigation, PSD color modes, Prepare CLRD, Firefly startup, local text detection, Windows font recovery, and synthetic Generative Fill controls.

  **Regular installation.** Installed `desktop/dist/regular-3ea72f3-step13/win-unpacked` from `local/regular-install`. The package was built from `89c6dce`, and subsequent commits through `0a774f2` changed test files only. All 40 installed package files matched the verified package. The updater feed and uninstaller matched the verified 43-file backup, and official automatic updates remain enabled. Installed archive SHA-256 is `E39E0B9AA8E8C3A792619E603BEA22BB05B929F5CA446ED189F9827BC8675956`. Rollback is at `desktop/dist/local-backups/20261127-211345155-before-3ea72f3-refine-step13/typer-studio`.

## Tracked issues

- [x] **Refine gets stuck on a deleted Codex chapter chat (2026-11-27).** Chapter 17 still pointed at a thread whose resume returned `no rollout found`. Replaced that one saved link with a fresh resumable chat and verified zero model turns and an unchanged `en.txt`. The previous binding is backed up at `desktop/dist/chapter-chats-before-repair-1795751740648.json`.

  Commit `168b63e` makes relinking or running Refine recover when Codex reports that the exact saved thread is missing. An initial review retries once in the replacement chat. A follow-up remains in the draft field and prompts for a fresh initial review. Provider failures retain the saved link. The disposable-profile tests covered a real missing-rollout response, chapter isolation, a restart, and the initial-review and follow-up paths with simulated replies.

  The source and Windows package passed both Refine and chapter-chat suites. The installed package contains 40 verified files and preserves the official update feed. Installed archive SHA-256 is `511C86B76E66D8439BEA34B6B9035B0E9DBA13784CF9A388062D8189D0694B93`. Rollback backup is `desktop/dist/local-backups/20261127-105949669-before-refine-chat-recovery/typer-studio`.

- [x] **Refine rejects a full thought line when the approved wording omits its tag (2026-11-27).** In Chapter 17, page 24, both reviewers approved a wording-only replacement for a selection including `(): `. The replacement check interpreted the omitted marker as a deletion. Refine now copies the selected original marker onto the approved wording, preserves the recorded vote verbatim, and validates the final edit before enabling Accept. Tests still reject changed tags, notes, and line counts. The original Chapter 17 case was verified read-only.

- [x] **Adobe Firefly window stays visible and clicks pass through it (Windows, 2026-11-27).** Confirmed after rebuilding from upstream `425ab7b`. A blank **Adobe Firefly** frame covered the editor. A click inside it reached the script editor underneath. Windows reported the Firefly helper hidden. Resizing and minimizing/restoring the editor left the frame in place.

  **Reproduced the trigger.** On startup, `web/generative.js` asks for Adobe status. A saved Adobe session makes `desktop/src/firefly.js` create a hidden `BrowserWindow` owned by the editor, which may still be waiting for its first `ready-to-show` event. A disposable TypeR profile with a simulated saved Adobe session showed the same frame. A two-window Electron 45.2.1 test reproduced it when the hidden owned window was created before the editor first showed. The helper reported `isVisible() === false` and logged no `show` event. Computer Use captured its blank native frame over the visible editor. The exact internal cause in the Windows window compositor or Electron remains unverified.

  **Comparison tests.** The frame was absent when the test created the helper after the editor first showed, when it omitted the window owner, and when it loaded the simulated Adobe session in a detached `WebContentsView`. The detached view read the mock session without creating a second `BrowserWindow`. A fresh TypeR profile showed only the editor at startup. Explicit Connect opened the simulated sign-in and hid the window cleanly on success. The diagnostic runs used disposable profiles and generated no Adobe requests.

  **Fix.** Waiting for the first show event cleared a normal launch, but the overlay returned in a disposable maximized startup even though the editor had already shown. Commit `d1ea0a0` keeps the Firefly window independent of the editor on Windows. It still uses the same persistent Adobe session for account restoration and opens a sign-in window when requested.

  **Verification.** The previous Windows package failed `desktop/scripts/test-firefly-startup-window.js` at the ownership assertion. The source, rebuilt package, and installed executable passed simulated session restoration, credit lookup, explicit connect, cancellation, and teardown. A disposable editor started with saved maximized bounds and stayed clear when restored to its normal size. The full Firefly smoke test passed with its mock provider selection and GPT Image expectations updated, including a clean TypeR exit with the Adobe helper open. The rebuilt package passed the Generative Fill controls tests. The installed app opened with the normal Adobe session, displayed its current credit balance, and left the editor clear. The saved-session prompt for `003.psd` was dismissed with **Cancel**, leaving the recovered tab open.

  **Deployment.** Fetched and rebased `fix/windows-firefly-startup-window` onto `origin/main` at `425ab7b`. Built Windows x64 at `desktop/dist/firefly-independent-425ab7b-regular/win-unpacked` and installed it in the regular app directory. All 40 installed package files matched the build and the official updater feed matched the backup. Installed archive SHA-256 is `C8ADCCA07EE65319642620412E8C1B9A49D0549BE2D057553EF0460446F2EA29`. The previous installation was verified file by file in `desktop/dist/local-backups/20261127-085057593-before-firefly-startup-fix/typer-studio`.

### Refine picker deployment

Built Windows x64 on `feat/refine-model-picker` at `6683283`. All 40 installed files matched `desktop/dist/refine-picker-425ab7b-regular/win-unpacked`, and the official update feed was preserved. Installed archive SHA-256 is `5A1678BBCF3D79594A823EBAE24A255847702B978F1AD8298CC7111A1ABD931B`. The previous installation is backed up in `desktop/dist/local-backups/20261127-095028723-before-refine-model-picker/typer-studio`.

The source, packaged editor, and installed executable passed simulated reviews, including choosing options before sending, filtering effort levels, keeping choices through restart, changing models on a follow-up in the same chapter chat, full-line tag preservation, exact Undo, and stale edit protection. The installed executable passed the Firefly startup check. The installed Codex server listed 10 image-capable options, with GPT-6.2 Astra and high reasoning configured as the default. The catalog check did not submit a model turn.

## Implementation checklist

- [x] **0. Confirm the integration points.** The shipped panel has a selection toolbar and a live script textarea. The existing store adapter and per-tab TXT sync provide a precedent for adding behavior outside the compiled panel. A real Chapter 17 selection maps to page 24, entry 2, sections 1–2, and the Japanese header identifies `raws/024.png`. These were source and script checks.

- [x] **1. Prove a chapter conversation works.** Passed live on Windows on 2026-11-27 with Codex CLI `0.171.0-alpha.13.2`, the existing ChatGPT sign-in, and model `gpt-6.2-astra`.

  - **Selection and image.** A standalone client initialized `codex app-server --stdio` and started a persistent thread with the disposable chapter as its working directory and a confirmed read-only sandbox. It sent “The night train leaves at dawn.” and `raws/001.png` as a `localImage`. The randomly generated image showed two red triangles. Codex identified the color, shape, and count and coined the nickname “Scarlet Peaks.” The prompt contained none of those answers.
  - **Restart and recall.** The first client and server exited. A new client started a new server and resumed the saved thread ID. The follow-up sent only a question asking for the previous nickname. Codex returned “Scarlet Peaks.” Neither turn used tools.
  - **Persistence and cleanup.** Reading back thread `01a21939-0f6c-7401-b1f2-c520a8087857` returned exactly the two completed turn IDs in order. The test archived that chat and removed the temporary chapter. This verifies the CLI transport and chapter-chat lifecycle. TypeR UI integration and reviewer behavior have their own checks below.

- [x] **2. Prove instruction discovery and refresh.** Passed live on Windows on 2026-11-27 with Codex CLI `0.171.0-alpha.13.2`. The Git and non-Git fixtures contained identical root, series, and chapter `AGENTS.md` files. At thread start, `instructionSources` listed all three in root-to-chapter order for the Git fixture. Outside Git it listed only the chapter file.

  Seven review turns ran in the same read-only, non-Git chapter chat, `01a2193c-f2be-7780-a55f-df5bc8811f39`. The first two turns used native instruction loading and disabled file lookups to isolate automatic refresh. For turns 3–7 the test client reread every existing `AGENTS.md` from the chosen manga root through the chapter and included the current files, in order, with the follow-up.

  | Turn | Change before the request | Reviewer replies observed |
  | --- | --- | --- |
  | 1 | Start with a chapter rule selecting Sol | Sol |
  | 2 | Edit the chapter rule to select Terra, send a plain follow-up | Sol again, with the old chapter receipt |
  | 3 | Edit the chapter rule to select Luna, send current files | Luna, with the new receipt and inherited root and series tags |
  | 4 | Remove the chapter file | Terra under the series rule |
  | 5 | Edit the series file to select Sol and Terra | Both returned fresh answers in their existing reviewer chats |
  | 6 | Add a chapter override selecting Luna | Luna under the new chapter rule |
  | 7 | Remove the chapter and series files | Luna with the root receipt and only the root tag |

  **Participation evidence.** The test matched app-server subagent activity and child thread IDs to completed child turns. Each reviewer's own final reply carried the current request ID and an opaque receipt from its assignment. Child thread metadata confirmed `gpt-6.2-sol` at medium effort, `gpt-6.1-terra` at medium, and `gpt-6-luna` at high. The server reported zero model reroutes. The parent and reviewer chats were archived and the fixtures removed.

  **Initial implementation.** Keep the manga root as the upper boundary for chapter instructions. The initial version sent the contents of the complete current set on every review. The compact request now sends the same ordered file list with revision fingerprints and asks Codex to read the files as needed. Keep reviewer model names and effort settings in the instruction files. The initial live check covered the project's ordinary `AGENTS.md` hierarchy.

- [x] **3. Link the chapter and start fresh when needed.** Implemented and tested on Windows on 2026-11-27 in the TypeR Desktop development build.

  - **Controls.** Open the script tab's **Sync TXT** button (it shows the filename when linked). Under **Chapter chat**, choose **Link chapter chat** for a synced TXT, or **Choose chapter folder…** for a pasted script. An unresolved TXT path also opens the folder picker. The dialog shows the linked folder and a short chat ID. **Start new chat** creates a fresh read-only conversation for all tabs linked to that chapter in the active profile. **Change chapter folder…** reassigns only the current tab.
  - **Persistence.** TypeR stores the tab binding and the active Codex thread ID in its profile, keyed by the canonical chapter directory and panel profile. It saves a new ID only after Codex creates the chat. A live CLI probe showed that a completely empty thread disappears on exit. A short local TypeR context item makes a fresh thread resumable without a model turn or any previous discussion.
  - **Live verification.** The focused Electron test opened two different series' “Chapter 1,” linked a synced TXT and a pasted tab to the same chapter, and restarted TypeR twice with the same disposable profile. The right IDs survived both restarts. Resetting one chapter switched both of its tabs to the fresh ID. The other chapter kept its ID. With a synthetic model reply in the old chat, Codex read back its original turn ID and zero turns in the new chat. The test also verified picker cancellation, reassignment to another TXT, and the folder picker for an unresolved file path. Picker choices were automated. The app processes, TXT handle, Codex threads, and restarts were real.
  - **Reproduction.** From `desktop`, run `npm run content` and `node scripts/test-chapter-chats.js`. Add `--live-turn` to check preservation of an actual prior model reply. The TXT-sync and chapter-session regression suites also passed. The normal installed app was outside this development-build test.

- [x] **4. Map the selection to the Japanese and art.** The desktop resolves the live textarea offsets to physical page, entry and section and includes the matching Japanese, adjacent entries and exact raw images. It asks for corrected scripts or a corrected chapter link when it detects ambiguous alignment. A read-only check of the actual Stewart/Irvine and Francesca selection returned page 24, entry 2, sections 1–2 and `raws/024.png`.

  The disposable mapper suite covers partial and duplicate wording, divided balloons, multiple entries, cross-page selections, an inserted raw filename, BOM, pasted and unsaved text, notes, missing art, reordered entries and mismatched counts. The edit guard replays a proposed replacement into the original range and checks line structure. Mapping relies on the chapter scripts' physical ordering. Two identically structured files that were already misordered before linking can still require editorial judgment against the attached art.

- [x] **5. Return one review result.** The read-only CLI turn receives the current instruction hierarchy, selected range, context, and local images. The chapter workflow selects reviewers and decides on the exact candidate. TypeR checks claimed participants against actual child activity and fresh, request-specific replies, including the independent suggestion and the wording each child voted on. The card exposes missing reviews. A follow-up uses the same chapter thread.

  A live synthetic chapter required Luna at high effort and reuse on follow-up. Both turns in `01a21962-ae0c-70b2-b9b3-fb8a32af3adc` returned completed votes from child `01a21963-0494-7dc2-bfbc-07a78ab9f788`. The focused tests cover exact multiline ballots, disagreement, unverified participation, changed reviewer rosters, chapter-authorized fallback, and interrupted results. The packaged editor check below uses a separate fixture.

- [x] **6. Add the toolbar button and card.** Refine is the third control beside Bold and Italic. It uses the existing script-store adapter and the toolbar DOM, with no changes to the compiled panel bundle for Refine. The card shows the highlighted original, one candidate, progress, reviewer details and missing reviews. Enter submits a follow-up and Escape dismisses a focused card. The packaged editor test clicked the visible script row, highlighted the text, and started a review with one click. Restarting with the same isolated profile restored the right chapter chat and script without reviving the card.

- [x] **7. Apply the accepted edit through the editor.** TypeR validates the linked chat, source, exact range, editor revision, instructions and candidate before replacing the selection through the textarea's ordinary input and undo history. The packaged test verified one edit after a double Accept, one Ctrl+Z to restore it, no writes in read-only mode, and exact UTF-8 BOM/CRLF bytes after both Accept and Undo with two-way sync. Changes to the reviewed passage or instructions invalidate the candidate. The acceptance record goes to the chapter chat.

- [x] **8. Verify the packaged workflow.** The Win64 package passed the isolated Refine, TXT-sync and chapter-session suites. The automated panel suite used controlled reviewer replies for repeatable stale, cancellation, double-click, write-back and restart cases. A separate fault test terminated the disposable app's own Codex process and verified that the error left both the script and TXT intact. The existing 69 focused tests also passed.

  **Live packaged review.** The fixture required one independent Luna reviewer and exact agreement with the editor. One run produced a genuine disagreement about Japanese もう and left Accept disabled. A completed two-turn run used chapter chat `01a21966-4138-7481-83c8-e50971b2a9bf` and the same `gpt-6-luna` child `01a21966-7af5-75b0-a7d7-74c77307f0bb` on both turns. The follow-up changed only the second section. Accept produced the following entry, and one Ctrl+Z restored both original lines. Reading the chat history confirmed the exact before/after, location and follow-up turn ID. The local acceptance record did not create a third model turn.

  ```text
  "": Let's go.
  // It's already late.
  ```

  The disposable original was `"": Come on, let us go.` followed by `// It is late.`. The live reviewer count and model were chosen by the fixture's instructions. The three-model and reviewer-change checks are recorded in step 2. The user's manga was used only for a read-only mapping check.

  **Reproduction.** From `desktop`, use `node scripts/build-content.js --regular-install` to build regular content. Run `node scripts/test-refine-e2e.js "<path to TypeR Studio.exe>"` for the deterministic panel checks. Add `--disconnect` for a real stdio disconnect or `--live` for a signed-in review and follow-up. For a source launch omit the executable path. Run `test-refine-passage.js` and `test-refine-review.js` from the same scripts directory for the mapper and reviewer checks.

## Implementation references

### Windows refresh onto `425ab7b` (2026-11-27)

All 22 local commits were rebased. Upstream already supplied the WebAssembly content type, so the rebase kept its single entry. The pre-rebase branch is `backup/refine-before-upstream-425ab7b-20261127`.

The regular Win64 build is `desktop/dist/refresh-425ab7b-regular/win-unpacked`. All 40 installed package files matched it by SHA-256. The executable and `resources/app.asar` were replaced after verifying a 42-file backup at `desktop/dist/local-backups/20261127-before-upstream-425ab7b/typer-studio`. The official updater feed is intact. Installed archive SHA-256 is `D9A61BC2A8E8EAD63647B25016E1E49C6D707BA38C4E13C94A5BA13DF310EC75`.

The packaged editor passed Refine with controlled reviewer replies, chapter chat reset and persistence, two-way TXT sync, chapter recovery, Windows font recovery, offline WebGPU detection, and synthetic Generative Fill. An upgrade test created an unsaved chapter with the previous executable and restored it with the new one after the document database migrated from v1 to v2. To repeat it, run `node scripts/test-chapter-session.js "<new exe>" "<previous exe>"` from `desktop`.

The installed executable repeated the Refine, chapter recovery, TXT sync, font, offline detection and synthetic Generative Fill checks in disposable profiles. A further launch seeded with the signed upstream content manifest `4d8cde8aa9ba36d7` selected the bundled Refine build and passed the cache and range-response checks. The saved Adobe session and its click-through window need a separate visual retest under the open issue.

### Initial Refine installation on `d325ed9`

The final build of TypeR Studio 0.1.7 uses Electron 45.2.1 and the regular profile. Refine rereads instructions from the nearest ancestor named `Manga` through the linked chapter. Outside that layout the initial boundary is the chapter. **Sync TXT → Chapter chat → Choose instructions root…** selects a different ancestor for that chapter. **Start new chat** starts fresh for its linked tabs in the active profile.

The final rebased executable repeated the full Refine suite, actual Codex disconnect, chapter restoration, two-way TXT sync, and a live two-turn review. The final live parent was `01a21969-72cf-72b2-a9de-ffcfc985cf00` and both replies came from Luna child `01a21969-af33-7641-88ff-faee2dd15683`. It accepted the entry shown above, restored the original in one Undo, and verified the recorded before/after in the chat history. A simulated audit-write failure also verified that retrying the log writes the record without reapplying the edit.

- Tested package: `desktop/dist/refine-92917b7-regular/win-unpacked`
- Installation: `C:\Users\AKBAR\AppData\Local\Programs\typer-studio\TypeR Studio.exe`
- Verified rollback copy: `desktop/dist/local-backups/20261127-025257473-before-chapter-refine/typer-studio`
- All 40 installed package files matched the tested build by SHA-256. Only `TypeR Studio.exe` and `resources/app.asar` required replacement. The official updater configuration and existing uninstaller matched the backup. The installed archive SHA-256 is `D09B53BAFACDA177F262B8E8337BDB2FAE8A764EAF8E1ED0EAE446234CD41811`.
- After replacement, the installed executable passed the Refine editor suite, chapter-chat reset and two restarts, Windows font recovery, offline WebGPU detection and batch review, and synthetic Generative Fill. Each launch used its own disposable profile. Nothing is waiting for user action.

### Source and protocol

The small adapter is in [web/bridge.js](web/bridge.js). The toolbar is in the [compiled panel](web/panel/modern.index.js), and [web/script-sync.js](web/script-sync.js) owns linked TXT behavior. Use the [desktop preload](desktop/src/preload.js) and [main process](desktop/src/main.js) for the desktop boundary. Keep feature logic outside the compiled bundle so an upstream refresh has a small hook to verify.

The app-server guide documents thread start and resume, instruction-source reporting, and local image inputs. Verify these against the installed CLI in steps 1–2. [App-server protocol](https://developers.openai.com/codex/app-server) · [Codex instruction discovery](https://developers.openai.com/codex/guides/agents-md)
