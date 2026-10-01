# Idle/gameplay QA acceptance matrix

Device: `emulator-5554` (`sdk_gphone16k_arm64`, 1280x2856, installed Tokenfront versionCode `1790002024`, versionName `1.3.2`). Existing app data was preserved; no install, uninstall, clear, or injected state was used.

| Surface | Result | Evidence |
|---|---|---|
| Idle entry from Chronicle lobby | PASS | `lobby-scrolled-ui.xml` contains clickable `IDLE FRONT // OPTIONAL MODE`; `idle-screen.png`, `idle-screen-ui.xml` |
| Idle progress/settlement | PASS | UI showed `9810 CREDITS`, stage `199`, progress `10/20`, `+500 credits settled`; `idle-screen.png`, `idle-screen-ui.xml` |
| Idle upgrade action | PASS | Tap changed `AI CORE LEVEL 2` to `AI CORE LEVEL 3`, cost from 100 to 200; `idle-upgrade-after-tap.png`, `idle-upgrade-after-tap-ui.xml` |
| Chronicle entry/battle/exit | PASS | `chronicle-battle-entry.png`, `chronicle-back-paused.png`, `chronicle-result.png`, `chronicle-in-app-exit-lobby.png`; Android Back now pauses in Tokenfront (`RESUME`, `SIGNAL HELD / BATTLE PAUSED`), and in-app COMMAND DECK returns to Tokenfront lobby after a completed debrief |
| Skirmish entry/battle/exit | PASS | Existing `skirmish-mode-ui.xml`, `skirmish-battle.png`, `skirmish-battle-live.png`; shared Android Back handler pauses active matches without leaving the app; in-app result exit is the COMMAND DECK/LOBBY action |
| Rendered idle combat | LIMITATION | `idle-screen.png`: idle is progress/status UI only; no combat art, units, effects, or combat scene. No combat art/features added in this QA scope. |
| Widget locales en/ko/ja/zh at 320x568 | PASS | `test/idle/idle_screen_test.dart`; `flutter test test/idle/idle_screen_test.dart` = 4 passed |
| Widget landscape + large text | PASS | `test/idle/idle_screen_test.dart`; same result |
| Insufficient-credit upgrade disabled | PASS | `test/idle/idle_screen_test.dart`; same result |
| Save-error retry UI | PASS | `test/idle/idle_screen_test.dart`; same result |
| Full test suite | PASS | `flutter test` = 435 passed |
| Static analysis | PASS | `flutter analyze` = no issues |
| Physical Samsung Play1.3.1 | NOT TOUCHED | No physical-device commands issued |

## Changes

- Added `test/idle/idle_screen_test.dart` covering the requested idle UI matrix and retry/insufficient-credit behavior.
- Updated `lib/ui/idle_screen.dart` with an injectable repository for deterministic widget tests, retry UI after initialization/save failure, and overflow-safe header/battle rows.
- Added active-battle Android Back regression coverage in `test/widget_test.dart` and a root `PopScope` plus `BattleScreenState.pauseForBack()` implementation.
- Built and installed debug versionName `1.3.2`, versionCode `1790002024` over the existing app with data preserved; no uninstall/clear/injected state or physical-device commands.
