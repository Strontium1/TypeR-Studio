## Selected-text underline and strikethrough

1. Add underlined U and struck S toggles alongside italic in the Character panel, using its existing selection, layer-style, and undo paths.
2. Add matching selection shortcuts after italic and before Refine in the script toolbar. Carry marked ranges through the editor preview and normal typesetting path while preserving existing bold and italic behavior.
3. Draw the decorations on the page and use the existing Photoshop style fields so editable PSD text retains its formatting.
4. Exercise both controls, mixed formatting, toggling, and save/reopen with disposable text. Commit the feature separately on feat/underline-strikethrough.

# Refine a translation in TypeR Desktop

**Status, 2026-11-28.** The regular Windows installation uses Pi for Refine. The user's Accept or Apply authorizes the checked edit under ordinary chapter instructions. Step 22 records the manga rule updates, Windows build, and live verification.

Highlight English in the script editor and click **Refine** beside Bold and Italic. Use the arrow beside **Refine** to choose the Pi provider, model, and reasoning effort. Choices are saved per TypeR profile and used for later one-click reviews. Pi offers standalone wording options and a Page Review draft for multi-line selections. **Start new chat** starts a fresh Pi chapter conversation.

**The chapter owns the source and style rules.** Pi follows the applicable `AGENTS.md` files with closer rules taking precedence. Refine runs one model. The chapter's apply policy governs when TypeR can write its suggestions to the editor.

## Earlier Codex implementation

This section records the Codex development history and previous package checks. Step 21 retires the Codex Refine integration and its reviewer controls.

### Compact Refine request

TypeR sends the selected English, mapped Japanese, relevant nearby English, raw page paths, and the paths and revisions of the current `AGENTS.md` hierarchy. Codex can reuse unchanged rules it has already read in the chat and read files when a revision changes or is missing from context. A raw page is available through `view_image` on demand. Follow-ups carry the current draft and reviewer chat IDs when relevant. TypeR keeps its local file and instruction checks before applying any accepted edit.

The Chapter 17 page 24 selection measured 26,252 bytes of request text with one image attachment before the change and 1,123 bytes with zero attachments afterward. This is a comparison of the submitted message, excluding chat history and files Codex might open later. Focused tests passed for changed and removed rules, raw page references, multi-section context, and follow-ups. The Windows package and installed executable passed the editor suite with simulated reviews.

Installed `desktop/dist/refine-compact-425ab7b-regular/win-unpacked` with all 40 package files verified and the official updater feed preserved. Installed archive SHA-256 is `145EDA25B7D3168794C4A80D7307D0223FA8247764C8755B808A8F9ED1F433A1`. Rollback backup is `desktop/dist/local-backups/20261127-105009581-before-refine-compact-prompt/typer-studio`.

## Background reviews and reviewer selection

**Historical scope.** The Codex build introduced background reviews, passage remapping, and Custom reviewer slots. Pi reuses the floating panel and passage checks.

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

## Pi backend for Refine

Choose **Provider → `openai`** in Refine options to use an existing ChatGPT sign-in in Pi.

### Scope and settings

- Refine uses Pi. Select one provider, model, and supported reasoning effort. Store the choices per TypeR profile. Pi runs one model in one active conversation per chapter with a scoped read-only tool.
- Link the Pi session to the script's existing chapter folder and instructions root. Persist its history under the TypeR profile so it resumes after restart. **Start new chat** starts a fresh Pi conversation. Changing providers starts a fresh conversation so earlier history stays with the provider that received it.
- Keep Refine floating, draggable, and minimizable. While a request runs, the user can keep editing or switch pages and tabs. Preserve the review, current draft, and unsent follow-up on minimize. Scope responses and edits to their originating script tab, selection, and chapter binding.

### Single-line Refine

Selecting one line opens the line card directly. Show the original wording and exactly three distinct alternatives, even when the original already works. Offer **Minimal edit**, **Natural**, and **Shorter**. Every option keeps the intended meaning, voice, tags, and line structure. Give the recommended change a short reason.

Start with no option selected. **Accept** applies the selected alternative to the editor after the existing selection and source checks. **Dismiss** closes the card. An accepted standalone line is one undoable edit in TypeR and follows the existing TXT sync setting.

### Page Review for a multi-line selection

1. **Review the complete selection first.** In one Pi task, review the selected lines together for meaning, voice, flow, and consistency. Return one recommended replacement and a brief reason for each entry that merits a change. Keep the remaining entries as written. Three alternatives are generated when an entry is opened for further refining.
2. **Show the reviewed draft in script order.** Put the script filename, page, and reviewed-line count above the scrollable script list. Show the recommended wording where the initial review proposes a change and the original wording everywhere else. The model chooses the recommendation for each entry. The sample uses **Natural**. An orange dot marks each proposed change. Use an accessible status label with the marker. The script list replaces the separate finding cards. Omit the page-level prose caption.
3. **Refine an entry from its arrow.** Put an arrow to the right of each editable entry, including entries without a proposal. A divided balloon has one arrow for its selected sections, including `//` continuations. Keep page boundaries, tags, and physical section counts. Clicking an arrow highlights the entry and opens a shared line card beneath the script. Keep the script visible when switching between entries. Where the selected lines span pages, label each physical page in the draft.
4. **Show the original and three alternatives.** In the lower card, show the entry's original script wording and a short reason for the recommended change. Identify the recommendation that the page draft already shows. Use the same conversation and relevant page context to generate distinct alternatives. The user can compare them, even on an entry that the initial review kept.
5. **Accept a line into the draft.** Put **Accept** and **Dismiss** at the top of the lower card. **Accept** replaces that entry in Page Review, marks it with a green check, and returns focus to the script row. The script editor and linked TXT receive changes when the page is applied. **Dismiss** closes the line card and leaves the draft wording as it was. **Undo draft edit** restores the preceding draft choice without touching the script editor or TXT.
6. **Apply the page draft.** Put the button labeled exactly **Apply** at the bottom-right of Page Review. The footer sits beneath the scrollable script list and above the line card, with the number of draft changes shown separately. Keep **Apply** visible while the list scrolls. It commits the full displayed draft, including initial orange recommendations and accepted line refinements, as one TypeR edit. A radio choice in an open line card enters the draft only through **Accept**. Disable **Apply** when there is no change or the draft cannot be committed safely.

**Follow-ups.** Put **Ask for a tweak** in a collapsed field below the line options in both modes. A follow-up with an option selected revises that option and keeps the other alternatives. A follow-up without a selected option asks for a revised set. Keep the user's question and the relevant original and proposed wording in the same chapter conversation. A revised option enters the multi-line draft through the same **Accept** action.

### Applying edits safely

- Keep the original mapped passage and current draft in TypeR. For a multi-line result, associate each proposed replacement and reason with an editable entry from the submitted selection. Validate the entire review response against the mapped entries and request before showing it. Require three distinct, changed alternatives for a full line review. A focused tweak must preserve the other two choices. If the model returns the wrong count or repeats wording, retry once in the same chat and show an error if the retry is also invalid. Preserve tags, continuation markers, page headers, notes, blanks, and selection boundaries.
- Reuse the existing Refine mapper, original-selection navigation, replacement checks, and editor input path. Before applying a page draft, revalidate the chapter binding, original target spans, relevant context, source files, and applicable instruction revision. Remap safely after an unrelated edit or a tab switch. Block the batch before writing if a reviewed entry or relevant context changed, the mapping became ambiguous, or the rules need a fresh review. Keep the draft available for inspection.
- Apply the complete validated batch once through the normal editor history. Preserve all unselected text and the file's encoding, BOM, and line endings. One editor Undo restores the complete batch. **Undo apply** in Page Review uses that editor operation while the batch is the latest edit and restores the displayed choices to the draft.
- With two-way TXT sync, write through the existing sync cycle after the editor edit. Use the existing **TXT pending** and conflict handling. In read-only mode, the edit stays in TypeR until the user uses **Save TypeR to file**. Record the applied before and after wording for each changed entry in the chapter history. A failed history write can be retried independently of the edit.
- The user's **Accept** for a standalone review or **Apply** for a page draft authorizes the checked edit. Applicable `AGENTS.md` files guide the review. Use `TypeR Pi: suggestions only` in the applicable instructions to disable editor writes for that scope. A closer `TypeR Pi: manual apply allowed` overrides an inherited suggestions-only rule.

### Pi integration and request context

- Start with a small TypeR-owned worker around the installed Pi SDK. The earlier local discovery found Pi `1.6.1`. Verify the launch path and supported versions on Windows. Consider Pi RPC if it provides the required session and tool controls in the packaged app. Reuse the existing Refine UI and chapter association, with the Pi integration outside the compiled panel bundle. [Pi SDK](https://docs.pi.dev/latest/sdk) · [Pi RPC mode](https://docs.pi.dev/latest/rpc)
- Read Pi's provider and model catalog and show supported reasoning levels for the chosen route. Let Pi manage provider configuration and credentials. Verify which provider routes work in the restricted worker and which need an explicitly supported provider extension. Report unavailable saved choices before sending and show the chosen route or the returned model identity where available. [Pi model configuration](https://docs.pi.dev/latest/models-configuration)
- Show a lightning toggle next to reasoning effort for OpenAI Responses routes. Start in Standard and remember the preference. Switching speed changes the next review or tweak in the same chapter chat. Show the tier OpenAI reports when Fast is requested.
- Ask for the smallest response that serves the current action. The initial Page Review receives the entire selected English, mapped Japanese, nearby lines, and references to the applicable instructions and raws. The line and follow-up requests carry the target entry, current draft wording, and the question where relevant. Reuse unchanged context from the chapter conversation. Keep preview layout, offsets, colors, and save logic in TypeR.
- Resolve `AGENTS.md` from the configured manga root through the chapter, with closer rules taking precedence. Keep the applicable source, glossary, style, and formatting rules current on the next turn after an edit or removal. Give Pi a read-only reader for those rules, relevant glossaries, and mapped chapter files. Open a raw when needed or required by the chapter rules. Disable automatic coding context, general shell and file tools, unrelated extensions, and routine image attachments.

### Implementation checklist

- [x] **14. Prove the Pi connection on Windows.** The live connection test passed with managed Pi 1.6.1 and Node 26.9.0. Reproduce with `node desktop/scripts/test-pi-connection.js --live`. The catalog reported four configured provider IDs and the actual turns identified Luna on OpenCode Go and GPT-5.4 mini on OpenRouter, both at low effort. Each turn used one selected model. Luna opened the allowed 128 × 128 synthetic raw and the current rules, was denied `../outside.txt`, and reused its session in a new worker for the follow-up. Cancellation stopped a turn after its first tool event. Both passing providers worked without extensions. The separate direct OpenAI attempt did not complete, so the catalog entry alone is insufficient evidence of a working route. Evidence is in `desktop/dist/pi-step14-evidence.json`.

  **ChatGPT sign-in follow-up.** Pi 1.6.1 reported `openai` as a configured OAuth subscription provider. A live disposable Refine turn through the TypeR Pi backend used that sign-in and ran `openai/gpt-6-luna` at low effort. It read the fixture rules, returned one validated alternative, and left the TXT unchanged. Evidence is in `desktop/dist/pi-chatgpt-login-evidence.json`.
- [x] **15. Add and validate both review responses.** Pi returned three standalone alternatives and a full-selection draft with per-entry reasons. The split balloon kept its two sections and shared row. Source tests covered selections spanning pages, partial line selections, unchanged rows, fewer than three alternatives, duplicate wording, malformed replies, duplicate entry IDs, writes outside the selection, and unknown option tokens. In the package, the initial page review and line turns reused the same Pi session. A focused tweak replaced one option and kept the other two.
- [x] **16. Verify instructions, history, and context size.** The live package read general, series, and chapter rules through the scoped reader. File-only reasons used `CHAPTER-LAMP`, used `RENEWED-LAMP` after a chapter edit, and fell back to `SERIES-LAMP` after removal. Pi superseded the old tool context and kept the same session across those turns and a full TypeR restart. The edited chapter rule disabled editor writes and still returned suggestions. A provider switch and **Start new chat** each produced a different session. The plan's context measurements are below.
- [x] **17. Build the approved review UI.** Packaged checks used the Backend, Provider, Pi model, and effort selectors. The draft displayed the initial recommendations with orange markers, and Enter on the split balloon's arrow opened its alternatives and reason below the script. **Accept** staged a green choice and restored focus to its row. **Dismiss** preserved the draft. **Undo draft edit** restored the initial wording. The editor and TXT stayed byte-identical during those actions. The page header uses the selection count and the **Apply** footer sits outside the scrolling script. A held review could be minimized while switching tabs and was cancelled on dismissal. **Go to selection** restored the original tab and exact range.
- [x] **18. Wire and verify the final editor edit.** The live package applied one staged line choice and one initial recommendation together. The chapter history contained two before/after entries in one batch. Two-way sync wrote the expected UTF-8 BOM/CRLF bytes, and one native Undo restored the exact original file. Controlled package checks covered read-only editor changes with the file untouched, an unrelated autosaved edit and tab switch, a changed raw, a TXT conflict preserving both copies, and retry of a failed history write without a second editor edit. Source tests rejected edited target text and stale rules before applying.
- [x] **19. Verify the Windows x64 package.** The unpacked build at `desktop/dist/pi-refine-win-x64-verified/win-unpacked` passed the live Pi workflow with managed Pi 1.6.1. Packaged fault checks covered missing and incompatible installs, a provider rate-limit error, and cancellation. The same package passed the controlled Codex Refine suite, live Codex with two separate and reused Luna chats, TXT sync, and chapter chats across restarts. The live Codex test verified the changed instruction marker, three exact approvals, Accept, and one Undo restoring the exact original bytes. The 24 focused source tests, JavaScript syntax checks, and `git diff --check` passed. All app tests used isolated profiles and disposable files. The embedded content ID is `63468a6e959cabef`. The `app.asar` SHA-256 is `868B9945D3090A537507D985DE75B850DAE0377E47AC2C594194BF56681536C7`.
- [x] **20. Refresh the regular installation.** Fetched `origin` on 2026-11-28. Local `main` and `origin/main` both pointed to `3ea72f3`. Merged Pi commit `582134f` and compatibility fix `2d62b4d` on `local/regular-install`, whose build commit was `a57ee54`.

  **Live OpenAI verification.** The first installed turn authenticated through Pi, then hit a case mismatch when OpenAI returned the label `Minimal`. The fix normalizes recognized labels and preserves strict checks on tags, wording, and structure. The corrected installed executable passed five live turns on `openai/gpt-6-luna` at low effort through the existing ChatGPT OAuth subscription with the API-key environment variable unset. One model handled the standalone review, the page draft, a line review, and the restarted review and tweak in the same chapter chat. Line Accept changed only the draft. Apply committed one line refinement plus one initial recommendation in one editor edit. Standalone and page Undo each restored the original UTF-8 BOM/CRLF TXT bytes. The test used a disposable chapter and profile.

  **Regression checks.** The source and initial package passed 56 focused checks, chapter restoration, startup navigation, PSD color modes, Prepare CLRD, Firefly startup, offline detection, Refine, TXT sync, and chapter chats. The affected source checks and packaged Pi and Codex suites passed again after the label fix. The corrected installed executable passed the chapter restart and writable-handle check. The rollback copy also launched and passed startup page navigation.

  **Installed build and rollback.** Package `desktop/dist/regular-3ea72f3-step20-r2/win-unpacked` has content ID `fe945431506c6b59` and archive SHA-256 `BBE75D0B8C08278AA87F73030E75CE7FA72A8D6A34743F0222A89DB1DA2B04FB`. All 37 packaged files matched the regular installation. Only `TypeR Studio.exe` and `resources/app.asar` required replacement. The official updater file matched the verified 43-file pre-update backup at `desktop/dist/local-backups/20261128-163322081-before-pi-refine-step20/typer-studio`. Installation and live login evidence are in `desktop/dist/regular-3ea72f3-step20-r2/install-evidence.json` and `desktop/dist/regular-3ea72f3-step20-r2/pi-chatgpt-installed-evidence.json`. Reproduce the login test from `desktop` with `node scripts/test-refine-e2e.js "<installed exe>" --pi-chatgpt`.

- [x] **21. Retire Codex from Refine.** Refine opens directly to the Pi provider, model, and effort settings. Removed the backend selector, reviewer controls, and Codex desktop code in `d008bca`. The packaged migration test seeded a saved Codex backend and three Luna slots, then verified that Refine showed the saved Pi route and omitted the old controls. Old settings no longer affect review. The Pi chapter association, rules root, and history survive restart and tab changes.

  **Pi version and live login.** The first installed check found that managed Pi had updated to 1.7.0. Commit `2172be9` added support for 1.7.x alongside 1.6.x. A disposable Pi 1.6.1 session reopened in 1.7.0 with the original ID and wording. Five live turns through the corrected installed executable used `openai/gpt-6-luna` via ChatGPT OAuth at low effort. The scoped chapter reader was the only tool used. The checks passed for standalone Accept, Page Review draft-only Accept, Apply, exact TXT Undo, and reuse of one chat after restart.

  **Regular Windows build.** Fetched upstream `3ea72f3` and built `local/regular-install` at `d9c8ac8`. The 30 focused checks passed. Package and installed checks covered Pi migration, chapter links and restoration, startup page navigation, PSD color modes, Prepare CLRD, and TXT sync. The final package is `desktop/dist/regular-3ea72f3-pi-only-r2/win-unpacked`. Its 37 files matched the install. Content ID is `a02748c70ee69745` and archive SHA-256 is `BA91B2362250BBED731E54C1514AA1BB96B79154110CDF6B823664E8E4D64D59`. The official updater matched the verified 43-file rollback at `desktop/dist/local-backups/20261128-170232667-before-pi-only/typer-studio`, which passed a startup test. Installation hashes and live sign-in evidence are saved beside the final package.

- [x] **22. Use manual approval under the updated manga rules.** Updated the shared `D:\Scanlate\Manga\AGENTS.md` and all seven series copies. One model handles drafts and review. The user approves review edits. The chapter-specific source, translation, formatting, and omission guidance was preserved. The eight original files were verified and backed up under `desktop/dist/manga-agents-before-pi-approval-J7CzpO`.

  **Apply behavior.** Commit `13272fe` permits explicit Accept or Apply under ordinary `AGENTS.md` rules. Each commit still validates the target text, source, and current rules. An explicit suggestions-only directive continues to block editor writes. A read-only check against the actual Chapter 18 rule hierarchy returned Apply allowed. The packaged fixture had nonempty general, series, and chapter instructions and exercised both the default and explicit suggestions-only cases.

  **Installed and verified.** Fetched upstream `3ea72f3` and built `local/regular-install` at `c6eb4bb`. The 30 focused checks, packaged Pi, chapter links, TXT sync, startup page navigation, PSD color modes, and Prepare CLRD passed. The installed executable passed chapter restoration and five live Pi 1.7.0 turns using ChatGPT sign-in on a disposable chapter. Line Accept staged a draft, page Apply committed the selected wording, and one Undo restored the exact TXT bytes. The rollback copy passed startup page navigation.

  **Build and rollback.** The 37 files in `desktop/dist/regular-3ea72f3-pi-approval/win-unpacked` matched the installed app. Content ID is `dbf772e4e6dd890d` and archive SHA-256 is `512F3A2D23789E3CF107BED78C33C751924C4937EC8B99FFEDA17FF005A7C25B`. The official updater matched the verified 43-file rollback at `desktop/dist/local-backups/20261128-172927952-before-pi-apply/typer-studio`. Installation and live login evidence are saved beside the package.

- [x] **23. Require three wording choices for each line review.** Commit `5ffd13c` asks for Minimal edit, Natural, and Shorter even when the original works. TypeR validates the count and distinct wording, retries once in the same chat for a wrong count or repeated wording, and preserves the previous choices if a focused tweak fails. The initial Page Review still recommends changes only where useful. The 25 focused tests and the controlled Windows package checks passed, including standalone Refine, opening a Page Review entry, Apply and Undo, chapter restoration, startup navigation, PSD color modes, and Prepare CLRD.

  **Live Pi check.** The installed build passed five turns with `openai/gpt-6-luna` through ChatGPT sign-in on a disposable chapter. Standalone, Page Review entry, resumed standalone, and focused tweak each displayed three choices. The chapter reused one chat, and Undo restored the exact TXT bytes. Installation and live evidence are saved beside the package.

  **Build and rollback.** The 37 files in `desktop/dist/regular-3ea72f3-three-options/win-unpacked` matched the regular installation built at `da1ab00`. Content ID is `2a0664c5f6a3d985` and archive SHA-256 is `44537C14339078B72C33102CDD806E47D3D2B847546245C6432395D9B5E9132C`. The official updater matched the verified 43-file rollback at `desktop/dist/local-backups/20261128-175918290-before-three-options/typer-studio`, which passed startup navigation.

- [x] **24. Add the OpenAI Fast mode toggle.** The lightning button changes the requested service tier for the next review or follow-up and keeps the chapter chat and page draft. The Pi 1.7.0 worker sent `default` and `priority` on two synthetic GPT-6.2 Sol turns through the existing ChatGPT sign-in. OpenAI returned `default` for both, so Refine reports **Standard (Fast unavailable)** for that result. The controlled UI check covers both a confirmed Fast response and the Standard fallback.

  **Windows verification.** The 25 focused checks passed. Built `local/regular-install` at `a7b85e6`. The package and installed app passed the controlled Refine workflow. The package also passed startup navigation, chapter restoration, PSD color modes, and Prepare CLRD. The verified rollback passed startup navigation.

  **Install and rollback.** All 37 packaged files in `desktop/dist/regular-3ea72f3-pi-fast/win-unpacked` matched the regular installation. Content ID is `ce287384326f1995` and archive SHA-256 is `49077534A0FE7172A42D5D03043C93E4C0E35ED32EE94B5CAE5FCEB6066F0F2D`. The official updater matched the 43-file rollback copy at `desktop/dist/local-backups/20261128-200924202-before-pi-fast/typer-studio`.

### Pi context measurements

These measurements are from the live Windows package with Luna at low effort on OpenCode Go. Request bytes count the user turn text. Input totals include uncached input, cache reads, and cache writes reported by Pi across the turn's provider calls. Tool bytes count serialized returned content. Latency runs from the editor action to the result.

| Turn | Request bytes | Input tokens | Cache read | Cache write | Tool reads / bytes | Latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Standalone line and first rules read | 584 | 1,032 | 0 | 0 | 1 / 952 | 5.0 s |
| Page Review | 518 | 957 | 0 | 0 | 0 / 0 | 6.3 s |
| Open split balloon | 567 | 1,233 | 0 | 1,230 | 0 / 0 | 4.9 s |
| Focused tweak after restart | 549 | 1,798 | 1,568 | 227 | 0 / 0 | 2.9 s |

The chapter edit and removal each triggered one rules read. The recorded request bytes, provider usage, rule tool responses, and chapter-session checks are in `desktop/dist/pi-package-live-evidence.json`. The fixture supplied mapped Japanese and English and made art optional. The separate live connection test verified optional raw reading and denied access to an unrelated path.

The same package's live Codex baseline used a disposable greeting with Sol at medium effort and two Luna reviewers at high effort. The initial parent request was 1,362 text bytes and took 61.3 s. The follow-up was 1,604 bytes and took 31.6 s. Across the parent and both reviewers, Codex reported 504,372 and 317,038 input tokens, with 432,640 and 272,640 cached input tokens. These figures describe the complete recorded turns and include different provider accounting, prompts, and reviewer work. Per-turn evidence is in `desktop/dist/pi-codex-baseline-evidence.json`.

From `desktop`, run `node scripts/test-refine-e2e.js "<unpacked exe>"` for controlled Pi and editor faults. Add `--pi-chatgpt` for a live ChatGPT sign-in test or `--pi-live` for the OpenCode Go and OpenRouter tests. `node scripts/test-script-sync.js "<unpacked exe>"` and `node scripts/test-chapter-chats.js "<unpacked exe>"` cover TXT and chapter links. The Codex comparison is recorded above for its original package.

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

---

# Load and unload local Generative Fill models

**Approved December 12, 2026. Implemented December 13, 2026 on `feat/local-model-controls`.** The branch incorporates `origin/main` at `77d5950` so it reuses the existing download and removal controls.

Load LaMa Manga, FLUX.2 Klein 4B or FLUX 3 Klein once and reuse it across fills, page changes and breaks. Keep at most one local inpainting model in memory. Release it when the user unloads it, loads a different model, removes its files or exits TypeR. Remove both five-minute idle timers. Start each session with no model loaded. There is no startup preload or retention preference.

## What the user will see

Use the same local model button in three places. Put it beside the model selector in the **Generative Fill contextual toolbar**, beside **Remove** in **Settings → Generative Fill**, and inside the **status bar popover**. The toolbar and Settings show it only for local models. Each button reflects the model selected in its own view.

| Selected model | Button | What happens |
| --- | --- | --- |
| Files missing | **Download** | Use the existing download flow, progress and cancellation rules. A download alone leaves the model unloaded. |
| Downloaded and unloaded | **Load Model** | Initialize and warm up in the background. The user can keep editing. |
| Loading or warming up | **Loading…** | Disable the button. A fill for the same model waits for this load. |
| Ready | **Unload Model** | Release memory and retain the downloaded files for offline use. |
| In use or needed by queued fills | **Unload Model** | Disable the button and explain that jobs are pending. |
| Releasing memory | **Unloading…** | Disable the button until cleanup finishes. |

**Generate** still works in one click. If necessary, follow the usual download consent flow and load the model automatically. An ordinary fill and a manual load have the same retention behavior. Browsing or selecting a different model, switching pages, closing Settings and using a cloud provider leave the loaded model alone.

### Local model status in the main window

Keep a small status dot and a short label in the **bottom status bar**, immediately after the document dimensions and PPI. Show them even on the start screen, with no selection, with another tool active or while a cloud provider is selected. The indicator reports the model actually in memory. If LaMa Manga is loaded and the user browses FLUX, it still reads **LaMa Manga** until a switch begins.

| State | Status bar example |
| --- | --- |
| No local model in memory | Gray hollow dot · **No model loaded** |
| Loading or warming up | Amber dot · **Loading LaMa Manga…** |
| Loaded, idle or generating | Green dot · **LaMa Manga** |
| Releasing memory | Amber dot · **Unloading LaMa Manga…** |
| Load failure or unexpected exit | Red warning icon · **LaMa Manga failed** |

- **Hover or focus** the indicator to see the full model name, execution device and current status, including whether the model is generating. Show the failure reason when available. If the device is still unknown, say so. Clear the previous model's details when it unloads.
- **Click the indicator** or press Enter or Space to open a small popover directly above it. The popover contains a local model dropdown and the same **Download**, **Load Model** or **Unload Model** button described above. The user can manage the model without opening Settings or making a selection on the canvas.
- When the popover opens, preselect the loaded model. If none is loaded, use the last selected local model or the first available one. Browsing the list leaves the active generation provider and loaded model unchanged. Use the button to act on the selected model. **Remove** stays in Settings.
- A second click, Escape or a click outside closes the popover. Escape returns focus to the indicator. Closing the popover leaves ongoing work alone.

## Implementation

### 1. Keep all three controls in sync

- In [web/generative.js](web/generative.js), track downloaded files separately from the live worker or server. Keep the selected model separate from the loaded model. Publish the loaded model ID, confirmed execution device, operation in progress, outstanding work and any error to all three controls and the status indicator. Never persist a loaded flag across launches.
- In [web/app.js](web/app.js), reuse one button implementation in all three locations. Update it in place so a status change preserves prompt text, focus and selection. Detach listeners when a view closes or rebuilds. Keep keyboard activation, accessible labels, translated strings and narrow layouts usable.
- Place the indicator between `#status-doc` and `#status-typer` in [web/index.html](web/index.html). In [web/app.css](web/app.css), match TypeR's status bar styling and keep the dot visible when space is tight. Allow the label to truncate with the full text available on focus or hover. Keep the popover inside the window and outside the status bar's clipping area. Pair color with readable text and an accessible name.
- In [desktop/src/preload.js](desktop/src/preload.js) and [desktop/src/main.js](desktop/src/main.js), expose FLUX load, unload and status through the existing local AI bridge. Validate the sender and supported model IDs. Report unexpected exits to the renderer and query current status when the UI reconnects. Use the actual device reported by the LaMa session or the active FLUX engine. GPU availability alone cannot establish which device ran the model.

### 2. Make Load Model do the expensive work

- **LaMa Manga.** Remove the idle termination in `releaseWorker`. Add explicit load and release requests to [web/lama-worker.js](web/lama-worker.js). Reuse its ONNX session creation, WebGPU path and CPU fallback. Run one small synthetic mask on a 512 × 512 test canvas to warm up the session. Dispose of temporary tensors and keep the session for subsequent fills. On unload, release the session, terminate the worker and clear its references.
- **FLUX.** In [desktop/src/local-ai.js](desktop/src/local-ai.js), remove the idle shutdown in `generate`. Reuse `startServer` for manual and automatic loading. Verify the engine is ready and measure first-use work beyond its capabilities check. If needed, run a small synthetic warm-up through the actual generation path before showing **Unload Model**. On unload, wait for the owned process to exit before reporting success.
- Manual warm-up uses local synthetic data only. Discard the result without touching a page, layer, history, generation tray or usage counter. When Generate starts a cold model, use the requested fill for any first-run work so it never pays for two generations.

### 3. Switch safely and protect queued work

- Serialize changes to the loaded model across both engines. Share one pending load across repeated clicks and same-model requests. Check availability and required files before releasing a working model. If a download is declined or fails, leave the current model running.
- Capture the model when each job is queued, including Remove Text and batch jobs. Keep local jobs in submission order. Finish the current model's active work before the next model takes over. Wait for the old worker or server to stop before allocating the next one. A queue of LaMa → FLUX → LaMa must run in that order without losing the last job.
- Block manual unload, replacement or removal that would disrupt queued or running work. Recheck in the operation handler as well as the UI. Release job counts on success, failure, cancellation or page closure. If inference continues after cancellation, keep the engine busy until it finishes or stops. Leave cloud job scheduling unchanged.
- **Remove** stays a separate Settings action. Once idle, unload the target if necessary, then use the existing deletion path. Preserve shared FLUX files required by other installed models. Unload and exit never delete model files.

### 4. Recover from failed loads and crashes

- Handle missing files, insufficient memory, startup timeouts, worker errors, device loss and unexpected server exits. Stop partial resources, clear the failed load, settle affected requests and show an actionable error. Return to **Load Model** if the files are usable or **Download** if missing. Retry on the next explicit load or fill.
- Match replies and exit events to the worker or server instance that produced them. Ignore late events from an old instance. If shutdown fails, report it and block a second engine until the first is confirmed gone. A renderer reload must reconcile any surviving FLUX server before starting another model.

### 5. Close cleanly and recover after forced exit

- **Normal close.** Let the unsaved-work decision finish first. Cancelling close preserves the model and jobs. Once quit is confirmed, stop accepting jobs, cancel outstanding work, release LaMa and stop FLUX. Keep cleanup safe to repeat, bound the wait and retain the existing process-exit fallback.
- **Forced close.** The renderer owns LaMa's worker. FLUX runs independently, so retain its detached watchdog and two-second parent check. Handle watchdog startup failures explicitly and keep recovery information until the engine exits. Forced termination can bypass every in-app quit handler.
- **Next launch.** Retain stale-record cleanup. Strengthen process identification with the expected executable path and process creation time alongside the PID. If ownership cannot be established, leave the process alone and report the ambiguity. Test PID reuse and a separate running copy of the engine. Recovery must never unload another application's model.

## Verification before delivery

| Check | Passing result |
| --- | --- |
| Session and idle behavior | No startup load. Manual load and first-use Generate each start one engine. Advance test clocks past five minutes and repeat a real fill after a break longer than five minutes. The same worker or server handles it without another load. |
| Real model timings | In a disposable Windows profile, measure cold Generate, explicit load, first fill after load, immediate repeat, post-break fill and a fill after unload for all three models. Use the same synthetic image and mask. Record session or process identity, timing and memory before and after unload. Separate initialization time from inference. |
| All three controls | Drive the toolbar, Settings and status bar popover with mouse and keyboard. Check disabled states, prompt preservation, reopening Settings, rapid clicks, layout and live updates. Browsing causes no load or unload. Verify offline reload after Unload and file deletion only after Remove. |
| Status bar | Test the start screen, narrow layouts, tool changes, page switches and cloud providers. Verify the actual model stays visible while browsing another. Check hover and keyboard details during loading, generation, CPU fallback, unload and crashes. |
| Popover | Open it without a selection, load and unload from it, and verify updates in Settings and the toolbar. Check Escape, outside click, focus return and repeated opening. Closing it must preserve work in progress. |
| Competing work | Exercise same-model requests during load, mixed-model batches, cancellation, page closure and switching in both directions. Verify no overlapping engines, dropped jobs, duplicate fills or changes to cloud behavior. |
| Failures | Inject failed startup, worker loss, server exit, late replies and failed shutdown. Verify that all three controls and the indicator recover, that old events cannot clear a newer session and that retry works. |
| Exit and recovery | Cancel an unsaved close, then close normally. Force-stop the actual test app process while loading, idle and generating. Verify worker and server cleanup with Windows process handles, relaunch and check stale records. Confirm unrelated processes and downloaded files survive. |

Run focused tests and packaged Generative Fill, startup and chapter-session checks with disposable profiles. Report real-model results separately from simulated checks. Preserve the existing integration branch's unrelated work when bringing this plan and the tested feature into the regular build.

## Baseline and branch notes

The branch starts at local `main` (`a6ce7e7`). The installed build tested was `58dca5e`. At planning time the local `origin/main` reference (`77d5950`) was 147 commits ahead of `main` and included the newer Download and Remove controls. Reconcile those changes before implementing the UI and reuse the existing download flow. Keep the Refine and formatting history in the integration branch's `PLAN.md` when merging.

In the original packaged build, a 512 × 512 LaMa fill took 0.67 s after a 30-second pause and 13.55 s after triggering the idle cleanup early. FLUX.2 took 4.66 s and 9.92 s respectively. The original FLUX.2 server exited within 0.07 s on normal close and 0.31 s when the test app was forcibly closed during a fill. Relaunch cleared its stale record. These measurements establish the baseline for future tests. FLUX 3 was not timed.

## Implementation notes

The status bar button opens the local model controls directly. It works on the start screen and remembers a choice in the popover during the current session. It leaves the generation service unchanged. With no model loaded, **Generate** still starts a normal fill, including any download confirmation the selected model requires.

LaMa keeps one worker and ONNX session. FLUX keeps one local server. Manual loads run one synthetic fill at 512 × 512 for LaMa and 256 × 256 for FLUX. A 512 × 512 FLUX.2 warm-up was slower and gave no consistent improvement on the next request in the comparison run. Generation itself retains the original image, mask, resolution and sampling rules. The two five-minute idle timers are gone. Startup, cancellation and shutdown still have time limits in case an engine stops responding.

The renderer queue protects active fills and pending Remove Text pages. Windows records the engine executable, process creation time, owning TypeR process and engine PID. A hidden watchdog holds process handles until either the engine or the application exits. Recovery ignores an unverified process and records a warning. The worker for LaMa belongs to the renderer and exits with it.

### Repeating the checks

Run from `desktop` after `npm run content`. The desktop checks use fresh profiles and synthetic pages. Live runs require the downloaded models in the source profile and enough free space to copy them. Use a packaged executable as `$exe`. For the two empty-profile checks, omitting it runs the development build. For the other live checks, use `--dev` in its place.

```powershell
node --test scripts/test-local-models.js scripts/test-local-engine-guard.js scripts/test-generative-levels.js scripts/test-firefly.js scripts/test-gemini.js
node ../scripts/test-locales.js
node scripts/test-local-engine.js $exe
node scripts/test-local-model-ui.js $exe
$source = Join-Path $env:APPDATA 'TypeR Studio'
node scripts/test-local-controls.js $source $exe
node scripts/test-local-competing.js $source $exe
node scripts/test-local-exit.js $source $exe
node scripts/test-local-live.js $source $exe
```

The last check includes a measured 310-second pause for each model. `--quick` skips those pauses. Each measurement reports the worker count or native PID, elapsed time, available progress markers, app and engine working sets and system-wide GPU memory. Other applications can affect the GPU total and the time spent on a fill.

## Windows verification on December 13, 2026

Both x64 packages use TypeR Studio 0.1.11. The feature build uses `44c7d45` (content `deb822bb26007ae8`). A separate checkout combined the feature with `local/regular-install` at `58dca5e` for verification, producing `9b69d2f` (content `be77d80ddf61baa2`). The combined package retains the other local features. The regular branch and installed program were left in place.

### Real models

The feature package used copies of the downloaded files in a fresh profile, with network access blocked. Each fill used the same 512 × 512 synthetic page, mask and prompt. LaMa used WebGPU. Both FLUX models used Vulkan on the NVIDIA GeForce RTX 4070 Laptop GPU. These are single-run elapsed times in seconds unless marked otherwise.

| Model | Cold Generate | Load Model | First fill after Load | Immediate repeat | After 310 s | Generate after Unload |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| LaMa Manga | 15.266 | 11.652 | 0.350 | 0.344 | 0.665 | 8.087 |
| FLUX.2 Klein 4B | 11.521 | 6.565 | 10.895 | 10.367 | 47.603 | 16.057 |
| FLUX 3 Klein | 22.316 | 9.173 | 13.955 | 19.572 | 14.338 | 21.396 |

| Model | Cold → retained → restarted | Cold to engine marker | Marker to result | Unload | App MiB | Engine MiB | GPU MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| LaMa Manga | W1 → W2 → W3 | 13.501 | 1.765 | 34 ms | 1398 → 641 | in app | 2750 → 1918 |
| FLUX.2 Klein 4B | 38620 → 37228 → 41648 | 1.788 | 9.733 | 332 ms | 541 → 540 | 2251 → 0 | 5956 → 2350 |
| FLUX 3 Klein | 23788 → 3948 → 18024 | 1.824 | 20.492 | 367 ms | 537 → 532 | 2579 → 0 | 6151 → 2123 |

- The cold fill loaded the model automatically. We unloaded it before timing the manual load. The first fill, immediate repeat and post-break fill all used the same manually loaded instance. The last fill started a new one. W1–W3 identify LaMa workers in order of creation. The FLUX numbers are server process IDs.
- The cold timing splits at ONNX session creation for LaMa and the server capability check for FLUX. The remaining time includes first-use work, inference and returning the image. FLUX can still do substantial work after its capability check.
- Memory columns show the working sets of TypeR and the native engine, plus system-wide GPU memory, after the post-break fill and about 1.2 seconds after unloading. Other applications affect the GPU total.

### Generate without a manual load

Two follow-up runs used the combined package. Neither run pressed **Load Model**. Both runs ended with **Unload Model** and the downloaded files were still present.

- **LaMa Manga** used the actual editor button on four identical synthetic pages. From button click to new layer, it took 15.055 s cold, 2.743 s immediately, 2.732 s after 30 s and 2.732 s after 310 s. The same WebGPU worker handled all four pages. This measurement includes the editor and automated UI waits in a hidden test window.
- **FLUX.2** repeated the 512 × 512 generation test on server PID 45204. It took 12.734 s cold, 10.687 s immediately, 9.728 s after 30 s, 9.264 s after 310 s and 9.176 s on a final immediate repeat. On all four warm calls the renderer recorded both engine-start and engine-ready in the same millisecond.
- In the first package run, the 47.603 s FLUX.2 result used the same process as the preceding 10.367 s fill. The engine-ready event arrived 1.016 s into the slower request. Keeping the server alive removes TypeR's idle restart. The time spent generating an image can still vary.

### Controls, jobs and cleanup

- The combined package passed start-screen, toolbar, Settings and popover checks on the real models. Warm-up left documents, layers, history, the generation tray and usage totals unchanged. A repeated click shared the load. Model changes preserved the prompt, focus and text selection. Browsing the list left the active provider alone.
- LaMa → FLUX.2 → LaMa executed in order with a release between models. A queued fill blocked a manual switch, unload and removal. Cancellation worked during startup and inference. **Unload Model** preserved offline use. **Remove** deleted only the selected model's private test files and retained the shared FLUX assets while needed.
- On Windows, forced termination of a disposable app using CPU LaMa closed its renderer in 278 ms. The FLUX.2 process exited in 192 ms during loading, 495 ms while idle and 494 ms during generation. Relaunch cleared stale records. Reloading the renderer reconnected to the same server. A deliberate server crash produced a failure indicator and a successful retry. Cancelling the close prompt preserved the replacement process. Normal quit released it in 562 ms.
- Separate process tests used disposable children to check executable and creation-time mismatches, reused PID information, a live owner, watchdog startup failure and recovery of a verified orphan.

### Additional checks

- All 73 focused tests passed on the feature branch. All 97 passed on the combined checkout, including the same 73 and 24 chapter and file tests. JavaScript syntax and all 17 translation catalogs passed. English and all 17 translations fit the 800-pixel window with simulated model state.
- Both packages passed the empty-profile IPC and editor tests. Simulations covered download progress, failure, retry, delayed messages, lost devices, closing active and queued pages and retaining the model through two-page Remove Text detection and filling.
- The combined package passed startup, chapter navigation, PSD saving and relinking, alignment and tone controls and the controlled Pi Refine workflow. The Refine screenshot check first timed out with a fully hidden window and passed with rendering enabled in an inactive transparent test window.
- Local text detection passed on CPU and WebGPU. The WebGPU run covered cropping, batch review, masked PSD and PNG copies, a deliberately missing detector, fallback and recovery with no detector network requests.

These tests used Windows, disposable profiles and synthetic pages. Provider replies and download failures were simulated. No paid provider calls, fresh multi-gigabyte downloads, forced physical out-of-memory conditions or macOS tests were performed.
