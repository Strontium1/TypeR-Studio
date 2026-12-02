# Local manga text detection

1. Establish a local benchmark. Run Comic Text Detector on the saved Chapter 13 page 008 regression composite and pages from other series. Keep manga inputs and generated masks in ignored build output. Record runtime and inspect coverage of main lettering, furigana, text over art, and false selections. Compare the regression against the existing saved Temizle mask.
2. Pick the mask processing based on the benchmark. Compare a whole-page pass with overlapping crops if small lettering drops out. Keep the mask at page resolution and retain separate letter cores and selection margins. Evaluate changes against both the regression and pages from other series.
3. Replace the detection transport. Run inference in a worker using local model and runtime files. Route Detect Text, batch review, and batch removal detection through the same backend. Surface initialization failures locally and honor cancellation. Remove Temizle uploads, tokens, and health probes.
4. Package an isolated Windows build and exercise the real commands with external requests blocked. Check actual masks, review behavior, cancellation, and missing assets. The fill provider is a separate step. LaMa can fill locally once its assets are installed.
5. Record the verified results, build location, reproduction commands, and remaining limitations.

## Benchmark

The local benchmark used the published Comic Text Detector ONNX weights with OpenCV preprocessing and ONNX Runtime on the CPU. It used the saved Chapter 13 page 008 PSD composite and one raw each from Koi wa Nail ja Kakusenai, Munou Saijo wa Akujo ni Naritai, and Shindou Yuusha to Maid Onee-san. All four comparisons are under `desktop/dist/local-text-benchmark`. The model ran on the whole page at 1024 pixels on the long edge and on overlapping higher-resolution crops. The overlays compare the whole-page threshold of 0.50 with crop thresholds of 0.50 and 0.65. [Model source and release](https://github.com/dmMaze/comic-text-detector)

| Mask on the Chapter 13 regression | Main ink pixels selected | Furigana ink pixels selected |
| --- | ---: | ---: |
| Whole page, 0.50 | 14,584 / 14,584 | 730 / 730 |
| Overlapping crops, 0.50 | 14,584 / 14,584 | 730 / 730 |
| Saved Temizle response | 14,507 / 14,584 | 617 / 730 |

These counts cover dark pixels in five hand-marked main-text regions and seven furigana regions, before TypeR's gap repair or selection margin. They quantify the regression crop only. The whole-page pass is the default. It covered the printed lettering in the sample and avoided some false selections from cropping, including a belt buckle and a ribbon. The Shindou page still had partial masks on large SFX over artwork and false selections on several motion strokes. The Koi page also had some balloon-edge marks selected. Review is useful before batch removal on pages like these.

### Selection-local detection

Select > Text uses the active selection as its input. The editor copies its bounding crop, replaces unselected pixels inside that crop with white, and clips the final mask to the original selection after the cleanup margin. Without an active selection it uses the whole page.

Fitting a small crop to a 1024-pixel long edge can make glyphs too large for the offline model. On two dotted dialogue bubbles on Chapter 37 page 009, that approach missed parts of letters and punctuation. The worker now limits crop scaling relative to the page's size and centers smaller crops on white. The packaged and installed applications recovered 5,697 of 5,697 and 6,577 of 6,578 dark pixels from the whole-page detector's mask in the two marked rectangles, with no selected pixels outside either rectangle.

Set `TYPER_TEST_PATTERNED_PSD` to the original `009.psd` to include this check in `node scripts/test-text-mask-e2e.js`. The script opens a read-only copy and blocks external requests. On the hosted feature branch, `node scripts/test-select-text-in-selection.js` checks the same editor command against simulated Temizle responses, including the actual PNG upload and the clipped output mask.

## Build and test

### Text-line validation

The worker now reads the `det` text-line map alongside `seg` in one inference. It keeps segmentation near confident line centers, with a margin proportional to the line thickness for furigana. Substantial connected lettering can also support a selection when the line map misses stylized SFX. Neither check writes new selection pixels. Small isolated lettering with no line support can still be missed; a large art detail can still pass the fallback.

On Joou Heika chapter 16 raw page 026, the WebGPU worker at 0.50 kept all 105,962 previously selected pixels inside four marked dialogue regions. Outside them it went from 6,856 pixels across 46 connected components to none. Counts are at page resolution before gap repair and selection margins. The Munou comparison mask was unchanged. On the Chapter 13 regression, the only change was 71 pixels on a balloon edge. On Koi the large sound effects remained selected while small balloon-edge detections were suppressed. Before/after overlays are under `desktop/dist/local-text-benchmark`.

Set `TYPER_TEST_JOOU_026` to the path of the private original PNG to include this page in `test-text-mask-e2e.js`. The test checks all four dialogue regions separately and counts false selections on the rest of the page.

Run from `desktop` after installing the repository's npm dependencies.

```powershell
npm run text-model
npm run content
node scripts/test-text-mask-e2e.js
```

`npm run text-model` downloads and verifies the published weights. Pass `-- path-to-model.onnx` to use a local copy. Builds with the model available include it and the ONNX Runtime files. The model download is a build step. Detect Text and the detection stage of Remove Text read those files locally. They share the same mask pipeline, including the branch's gap repair and selection margin. The worker prefers WebGPU and falls back to WebAssembly on the CPU.

The separate Windows build uses its own profile and bundled content. Its official shell and content updaters are disabled so an upstream update cannot restore the remote detector. The ONNX Runtime license and notices ship with the build. The published model is an ignored local build input. Confirm its redistribution terms before sharing build binaries.

For the regular Windows installation, run `npm run content -- --regular-install` before packaging. This variant bundles the same offline detector and uses the regular profile and official updater. A later official shell or content update can replace the local fixes, including the offline detector.

```powershell
.\node_modules\.bin\electron-builder.cmd --dir --win --x64 --publish never '-c.electronDist=node_modules/electron/dist' '-c.directories.output=dist/local-manga-text-detection' '-c.win.signAndEditExecutable=false'
node scripts/test-text-mask-e2e.js 'dist/local-manga-text-detection/win-unpacked/TypeR Studio.exe'
```

The test blocks external requests and exercises Select > Text, batch review, worker cancellation, a missing-model error, and recovery. Pass `--cpu` to exercise single-page detection with hardware acceleration disabled. Plain-background removal runs locally. Artwork removal follows the user's selected fill provider. Local LaMa can fill offline once its assets are present.

## Verification

- The isolated Windows executable passed the offline integration test. The fixture's horizontal and vertical lettering was selected, and the blank area stayed clear. TypeR reported about 1 second for the first WebGPU inference and 0.23 seconds on a later run. These times exclude model initialization.
- The packaged app selected the lettering on the original 1741 × 2476 Chapter 13 raw in 1.23 seconds of model inference. The current PSD composite was already cleaned and yielded an empty selection. Both were opened from read-only file copies. The raw overlay is `desktop/dist/local-text-benchmark/packaged-008-raw-selection.png`.
- The source app passed the CPU-only single-page test with networking blocked. Inference on the same fixture took 65 seconds on this machine.
- All 24 focused tests for gap repair, chapter page handles, and automatic page closing passed.

## TypeR 0.1.5 refresh

Rebased `feat/local-manga-text-detection` onto upstream `0c44345`. All 14 local patches reapplied without conflicts. The rebased detector commit is `9203ed1`.

The refreshed Windows x64 build is under `desktop/dist/local-manga-text-detection-0.1.5/win-unpacked`. The packaged model hash matched the pinned weights. The build passed offline WebGPU detection and batch review, cancellation, missing-model recovery, chapter restart, TXT sync, and synthetic Generative Fill controls. All 64 focused tests passed. Two additional Photoshop Actions tests failed on a missing motion-blur distance in their test fixture. The same failures reproduced using the pre-rebase source and test files.

The packaged CPU-only check was stopped after more than five minutes of inference and remains unverified on 0.1.5.

## Regular installation restored

The regular app had selected confirmed upstream content `bf52d19fb04ae2d9` over its older local seed `15c035dc59c30b09`. The downloaded bundle lacked the chapter fixes, TXT sync, Generative Fill alignment control, and mask gap repair. Comparing the local branch patches confirmed that their rebased equivalents were present in the standalone 0.1.5 build.

Built the regular-install variant under `desktop/dist/local-manga-text-detection-0.1.5-regular/win-unpacked` and installed it in the usual TypeR directory with the existing profile and updater feed. The previous executable and app archive are backed up under `desktop/dist/local-backups/2026-11-18-before-offline-regular-075857039/typer-studio`. The installed executable and archive matched the tested package, and the updater feed matched the backup.

The installed executable passed GPU detection and batch review with external requests blocked, chapter restart and Save checks, and the full TXT sync suite. An isolated profile seeded with the older upstream manifest selected the local bundled fixes and successfully reached the test updater endpoint. The packaged build also passed the Generative Fill controls suite.
