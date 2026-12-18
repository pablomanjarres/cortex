#!/usr/bin/env bash
# Runs the iPhone app's unit tests on the newest available iPhone simulator.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIMULATOR="${CORTEX_IOS_SIMULATOR:-$(xcrun simctl list devices available --json | node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    const runtimes = Object.entries(JSON.parse(s).devices)
      // Plain iOS runtimes only; device-specific ones end in a model name.
      .filter(([runtime]) => /\.SimRuntime\.iOS-[\d-]+$/.test(runtime))
      .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }));
    for (const [, devices] of runtimes) {
      const phone = devices.find(d => d.name.startsWith("iPhone"));
      if (phone) { process.stdout.write(phone.udid); return; }
    }
  })')}"

[[ -n "$SIMULATOR" ]] || { echo "ios-test: no iPhone simulator. Install one with: xcodebuild -downloadPlatform iOS" >&2; exit 1; }

xcodebuild test -quiet \
  -project "$ROOT/ios/Cortex.xcodeproj" -scheme Cortex \
  -destination "id=$SIMULATOR" -derivedDataPath "$ROOT/ios/build"
