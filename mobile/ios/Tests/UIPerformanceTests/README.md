# Air UI performance tests

Run this suite on demand, for example before a release or after changing Home. It is separate from the Air test plans and push workflows. The shared `UIPerformanceTests` XCUITest target drives a running Release app. This keeps the same process, live data and caches across passes. Maestro covers functional journeys. `AirUIIntegrationTests` includes a clock benchmark for pager controls in a hosted window.

## First run

Use an English portrait iPhone or booted iPhone simulator with animations on. Run from the repository root with Xcode selected, Python 3.9+ and the usual mobile build dependencies. Prepare the beta SDK once per checkout and again after SDK changes. The test requires Futures in the top navigation. A bundled add-on can supply its required tab ID in its own `default-addon.txt` alongside the suite.

```sh
BRILLIANT_API_BASE_URL=https://api-beta.mytonwallet.org APP_ENV=staging npm run mobile:build:sdk
xcrun simctl list devices booted

RUNNER=mobile/ios/Tests/UIPerformanceTests/run.py
RESULTS=$(mktemp -d)
python3 "$RUNNER" --simulator "$UDID" --output "$RESULTS/before"
```

Set `UDID` to the selected simulator identifier. Each output directory must be new. The runner builds through `dev/iosXcodebuild.sh`, installs **UI Bench** (`org.mytonwallet.qa.uiperformance`) and launches it with the frame probe. This build has empty app entitlements and no wallet URL schemes. Use `--product /path/to/Bench.app` to reuse a matching prebuilt UI Bench for the same platform.

[accounts.json](accounts.json) contains public mainnet addresses already used in iOS Maestro tests. Wallet 1 uses the token display fixture, Wallet 2 the EVM fixture, Wallet 3 the collectibles fixture and Wallet 4 the activity fixture. They are view-only, with different accent colors. No signing material, private accounts or passcodes are needed. Balances, history and feature availability depend on the live service.

On an empty install the probe build imports the accounts. Subsequent launches verify the order, names, view-only type, network and addresses, reapply accents and select Wallet 1. The runner waits for the app to consume the fixture. A partial import or different accounts stop the run. Check connectivity and use a fresh dedicated test container if needed. The runner never deletes accounts or uninstalls an app.

## Periodic checks

The default `account-switch` scenario warms up once, then measures two passes of 1 → 2 → 3 → 4 → 3 → 2 → 1. XCTest checks the top tabs, the expanded card and every destination. Warm-up captures are excluded from totals. Avoid other builds or simulator activity during measurement.

```sh
python3 "$RUNNER" --simulator "$UDID" --output "$RESULTS/after" \
  --baseline "$RESULTS/before/summary.json"
```

Use a successful representative run as the reference. The runner checks the scenario, fixture, model, OS, platform, required add-on, warm-up and pass counts, and Instruments mode. An increase in aggregate gaps or combined hitch time fails the comparison. The JSON includes the deltas. To allow for noise, repeat the reference run and set explicit ceilings with `--max-gaps` and `--max-hitch-ms`. These override the corresponding baseline limits. A baseline is optional. Every run fails on incomplete data, unexpected hidden tab rebuilds, a display-link interval over 100 ms by default (`--max-interval-ms`), or a measured hang.

Each pass saves the test log, xcresult and raw probes. The output root contains `summary.json` and `swipes.csv` even when a performance budget fails. Keep results and traces outside version control. The revision is the checkout HEAD. Record any local edits and the source of a prebuilt product separately.

The probe counts display-link intervals over 1.5 times the expected interval. The CSV separates the drag, the first 200 ms after the Home commit and the following 700 ms. It reports synchronous time in list and tint updates started in the first window, even if they finish later. Asset preparation, first apply and tint timestamps are offsets from the commit. Blanks indicate missing events. A simulator can detect callback delays but cannot establish presentation hitch time.

## Physical display

Use an unlocked, paired development iPhone with UI testing permitted. Leave it in portrait. Replace `PHONE_UDID` with its identifier. If Instruments needs a different Xcode installation, set `INSTRUMENTS_DEVELOPER_DIR` to its developer directory.

```sh
python3 "$RUNNER" --device "$PHONE_UDID" --instruments --output "$RESULTS/device"
```

The runner attaches Time Profiler with Hitches at the XCTest ready marker and records each measured pass for 26 seconds. The Hangs threshold is 33 ms. The CSV counts full durations of app hitches starting in the first 200 ms from the first main-thread sample of `HomeVC.commitAccountTransition`. The next 700 ms are counted separately. The hitch budget includes both windows to catch displaced work. A delay flag is distinct from a hang. Missing tables, incomplete windows or missing symbols invalidate the run. Preserve the matching Release dSYM for manual inspection.

To repeat the older private Switch Bench protocol, launch that existing build with `-HomeFrameProbe YES`, start on Wallet 1 and pass `--foreground "$PID" --warmups 0`. This skips installation and account setup. Keep the same private fixture when comparing those results. Use `--addon-tab ''` only for a separate Futures-only comparison. Never put personal wallet data in this suite.

## Add a scenario

1. Add an XCTest class to the same target. Inherit from `UIPerformanceTestCase`, call `prepareHome()`, establish the initial state, then call `beginPass()` immediately before the gestures. Verify every destination and return to the start. Allow the last probe to flush.
2. Add a Python module alongside [account_switch.py](account_switch.py) and register it in `SCENARIOS` in [run.py](run.py). Give it the XCTest filter, a trace duration and a symbol that identifies one commit per gesture. Its `measure(files)` validates coverage and returns one row per gesture with drag, callback and later gap counts and the peak interval. Add interaction-specific columns there. For a new gesture such as a Home tab swipe, start and commit the frame probe at that interaction's boundaries.
3. Exercise the timing and regression checks locally with `python3 -B -m unittest discover -s mobile/ios/Tests/UIPerformanceTests`. Run the full scenario on a simulator, then confirm presentation timing on a physical display.
