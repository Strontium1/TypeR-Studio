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
