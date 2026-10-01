# Tokenfront release startup crash

## Reproduced and fixed locally
- Exact original AAB: ../monetization-preview-1.3.1-run-35599552922/app-release.aab, 1.3.1 / 1789993688. Original SHA-256 verified unchanged.
- Derived original split APKs signed with local Android debug key; release code and R8 output unchanged. Fresh package install on emulator-5554 (Android 17/API 37, arm64, 16384-byte pages). Other emulator packages were not modified.
- Package com.toris.tokenfront.tokenfront dies before MainActivity/Flutter: InitializationProvider -> WorkManagerInitializer -> Room.getGeneratedImplementation -> RuntimeException: Failed to create an instance of androidx.work.impl.WorkDatabase.
- Shipped DEX retains WorkDatabase_Impl class but has NO direct methods / public no-arg constructor. Room 2.2.5 consumer rule only keeps database class. R8 full-mode removes reflective constructor.
- Minimal fix: android/app/proguard-rules.pro retains WorkDatabase_Impl public constructor; wired via release proguardFiles. No changes to splash, Dart startup, billing or AdMob behavior.
- Billing remains unavailable without dart-defines, matching original workflow. Crash happens before Dart, not launch_splash or Dart ad initialization.

## Verification
- tooling/test_release_room_constructor.py fails original AAB, passes fixed AAB.
- Fixed minified release AAB: fixed-1.3.2-1789993689-EMULATOR-DEBUG-SIGNED.aab. NOT upload/Play-signed, not publishable as release update. No production secret accessed.
- Installed fixed device-specific splits as update without clearing data. Cold startup succeeded; three subsequent force-stop/relaunch checks each alive and resumed after eight seconds.
- fixed-startup.png visually confirms rendered Tokenfront lobby with Android first-run full-screen notice. Original startup.png shows previous unrelated app because Tokenfront died; not that app's crash.
- flutter test: 424 passed. flutter analyze --fatal-infos: no issues.
- Physical Samsung was READ ONLY: package metadata now shows release 1.3.1 / 1789993688, updated since initial context. No physical device install/start/clear/uninstall performed.

## Evidence
- tokenfront-logcat.txt: original fatal stack, UID 10246.
- room-mapping.txt and workdatabase-dex.txt: original R8/DEX evidence.
- regression-red.txt / regression-green.txt.
- fixed-tokenfront-logcat.txt, fixed-installed-package.txt, fixed-activities.txt.
- cold-start-results.txt and cold-starts/: three run logs/screens/activities.
- fixed-debug-signed-build-retry.log, flutter-tests.log, flutter-analyze.log.
- physical-package-readonly.txt; packages-before.txt; emulator-spec.json; original-aab.sha256.

## Limits and build issue
- Actual affected user device has not run this fix; Play signature/delivery not exercised. No commits, pushes, CI dispatch, store or backend changes.
- Initial local build failed on GeneratedPluginRegistrant integration_test registration while tests ran concurrently in same checkout; standalone build succeeded without source workaround. Serialize Flutter commands sharing checkout.
- Production/upload-signed new-version build remains parent task requiring existing authorized signing workflow. Workflow/pubspec versions were not edited; local build flags supplied 1.3.2/1789993689.
