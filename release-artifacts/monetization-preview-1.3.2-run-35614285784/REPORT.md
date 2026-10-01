# Upload-signed startup fix 1.3.2

- Artifact: app-release.aab, unchanged download from https://github.com/torisKR/aiArena/actions/runs/35614285784 (success).
- Commit: 596bc0ee8d032d538de4aa5bb43821dcb8c540bc, build/monetization-preview only.
- Version: 1.3.2 / 1790002022; package com.toris.tokenfront.tokenfront; target SDK 36; AD_ID present.
- SHA-256: bc6bb0cf4dc95a0262e4702260639bc643b53d3ce22781fd917a3c368f248572
- Upload certificate SHA-256: 3C:50:D8:B0:AB:9D:C4:F9:C6:2B:D9:06:9D:27:80:AE:B9:A2:39:C6:53:6D:1B:B0:DC:4B:15:82:3B:21:57:C5 (matches previous release).
- jarsigner: jar verified. Warnings include self-signed chain, no timestamp, POSIX metadata and JarInputStream manifest-order inconsistencies; full output retained in signature-verification.txt. No AAB rewriting/re-signing performed locally.
- Original 1.3.1 AAB failed shipped DEX constructor regression; local fixed AAB passed; exact downloaded upload-signed AAB passed. CI runs regression before artifact publication.
- Local flutter analyze --fatal-infos: no issues. Local flutter test: 424 passed. CI analyze and tests also passed (ci.log).
- Exact downloaded bundle converted using bundletool 1.18.3 to EMULATOR-ONLY-debug-signed.apks using existing debug key. This is NOT the shipping artifact.
- Updated emulator-5554 preserving installation/data, no uninstall or clear. firstInstallTime unchanged: 2026-09-21 23:21:24. Installed version confirmed 1.3.2 / 1790002022.
- Three cold starts passed: PIDs 14777, 14901, 15056 alive and MainActivity resumed after eight seconds; no FATAL EXCEPTION or Unhandled Exception in captured process logs. Evidence in cold-starts/.
- Emulator API 37, arm64, 16384-byte pages. No physical-device operation performed.
- Billing remains disabled; no Play upload, main push, backend deployment or secret changes.
- First CI attempt 35613207713 failed only because sdkmanager was not on PATH. Follow-up resolves it from ANDROID_HOME/cmdline-tools/latest/bin and succeeded.
- Preserved unrelated DESIGN.md, backend/, docs/idle-game-direction.md and existing release-artifacts/.

Actual affected devices and Play delivery remain untested; this is a build-only handoff.
