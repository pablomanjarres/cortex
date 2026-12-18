#!/usr/bin/env bash
# Builds the Cortex iPhone app and installs it on your iPhone.
#
# A free Apple ID signs the app for 7 days. Run this again before then; the
# app keeps its saved address and the page keeps its data between installs.
#
# Needs: Xcode signed in to your Apple ID (Xcode > Settings > Accounts), and
# the iPhone paired with this Mac, unlocked, with Developer Mode on.
#
# Optional overrides:
#   CORTEX_IOS_TEAM       signing team ID (found automatically when unset)
#   CORTEX_IOS_DEVICE     device UDID (first paired iPhone when unset)
#   CORTEX_IOS_BUNDLE_ID  bundle ID, if the default is taken on your account
#   CORTEX_PUBLIC_URL     Mac address built into the app (read from Cortex when unset)
#   CORTEX_API            local Cortex API (default http://127.0.0.1:3456)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROJECT="$ROOT/ios/Cortex.xcodeproj"
DERIVED="$ROOT/ios/build"
API="${CORTEX_API:-http://127.0.0.1:3456}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

say() { printf 'ios-install: %s\n' "$*"; }
fail() { printf 'ios-install: %s\n' "$*" >&2; exit 1; }

find_team() {
  if [[ -n "${CORTEX_IOS_TEAM:-}" ]]; then echo "$CORTEX_IOS_TEAM"; return; fi
  # Teams of the Apple IDs signed in to Xcode.
  local team
  team="$(defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier 2>/dev/null \
    | sed -n 's/.*teamID = "\{0,1\}\([A-Z0-9]\{10\}\)"\{0,1\};.*/\1/p' | head -1)"
  if [[ -z "$team" ]]; then
    # Fall back to the team on an Apple Development certificate.
    team="$(security find-certificate -c "Apple Development" -p 2>/dev/null \
      | openssl x509 -noout -subject 2>/dev/null \
      | sed -n 's/.*OU *= *\([A-Z0-9]\{10\}\).*/\1/p' | head -1)"
  fi
  echo "$team"
}

find_iphone() {
  if [[ -n "${CORTEX_IOS_DEVICE:-}" ]]; then echo "$CORTEX_IOS_DEVICE"; return; fi
  xcrun devicectl list devices --json-output "$WORK/devices.json" >/dev/null 2>&1 || return 0
  node -e '
    const devices = require(process.argv[1]).result?.devices ?? [];
    const phone = devices.find(d =>
      d.hardwareProperties?.reality === "physical" &&
      d.hardwareProperties?.platform === "iOS" &&
      d.connectionProperties?.pairingState === "paired" &&
      d.connectionProperties?.tunnelState !== "unavailable");
    if (phone?.hardwareProperties?.udid) process.stdout.write(phone.hardwareProperties.udid);
  ' "$WORK/devices.json"
}

saved_public_url() {
  if [[ -n "${CORTEX_PUBLIC_URL:-}" ]]; then echo "$CORTEX_PUBLIC_URL"; return; fi
  curl -fsS -m 10 "$API/api/data?key=cortex-web-settings" 2>/dev/null \
    | node -e 'let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
        try { process.stdout.write(JSON.parse(s)?.publicUrl ?? "") } catch {}
      })' || true
}

TEAM="$(find_team)"
[[ -n "$TEAM" ]] || fail "No signing team found. Sign in to Xcode with your Apple ID (Xcode > Settings > Accounts > +), then run this again."

DEVICE="$(find_iphone)"
[[ -n "$DEVICE" ]] || fail "No paired iPhone found. Connect it with a cable, unlock it and tap Trust. On first use, turn on Settings > Privacy & Security > Developer Mode."

SERVER_URL="$(saved_public_url)"
if [[ -n "$SERVER_URL" ]]; then
  say "Building with the Mac address saved in Cortex."
else
  say "No saved Mac address; the app will ask for it on first launch."
fi

BUILD_SETTINGS=(DEVELOPMENT_TEAM="$TEAM" CORTEX_SERVER_URL="$SERVER_URL")
[[ -n "${CORTEX_IOS_BUNDLE_ID:-}" ]] && BUILD_SETTINGS+=(PRODUCT_BUNDLE_IDENTIFIER="$CORTEX_IOS_BUNDLE_ID")

say "Building and signing for team $TEAM..."
xcodebuild build -quiet \
  -project "$PROJECT" -scheme Cortex -configuration Release \
  -destination "id=$DEVICE" -derivedDataPath "$DERIVED" \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  "${BUILD_SETTINGS[@]}"

APP="$DERIVED/Build/Products/Release-iphoneos/Cortex.app"
[[ -d "$APP" ]] || fail "Build finished without $APP."
BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Info.plist")"

say "Installing on the iPhone..."
xcrun devicectl device install app --device "$DEVICE" "$APP" >/dev/null

EXPIRES="$(security cms -D -i "$APP/embedded.mobileprovision" 2>/dev/null \
  | plutil -extract ExpirationDate raw -o - - 2>/dev/null || true)"
say "Installed. ${EXPIRES:+The signature expires $EXPIRES; }run npm run ios:install again before then."

if ! xcrun devicectl device process launch --device "$DEVICE" "$BUNDLE_ID" >/dev/null 2>&1; then
  say "Open Cortex on the iPhone. On the first install, allow it in Settings > General > VPN & Device Management."
fi
