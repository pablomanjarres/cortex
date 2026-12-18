# Cortex on iPhone

The iPhone app shows the Cortex your Mac serves, full screen, with its own icon. Your data stays on the Mac. The phone reaches it over Tailscale, the same way the [phone gym setup](gym-phone.md) does.

A free Apple ID signs the app for 7 days. After that it stops opening until you install it again, which takes one command. Your saved address and Cortex data survive reinstalls.

## What you need

- Xcode, with your Apple ID added in **Xcode > Settings > Accounts**.
- The iPhone simulator tools, if you want to run the tests: `xcodebuild -downloadPlatform iOS`.
- Tailscale on the Mac and the iPhone, and Cortex served over HTTPS as described in [Gym on your phone](gym-phone.md).
- The Cortex Mac app running whenever you use the phone app.

## First install

1. Connect the iPhone to the Mac with a cable. Enter your passcode and tap **Trust**.
2. On the iPhone, turn on **Settings > Privacy & Security > Developer Mode** and restart when asked.
3. On the Mac, run:

   ```bash
   npm run ios:install
   ```

   The script finds your signing team and the iPhone, builds the app, installs it, and prints when the signature expires.
4. The first time, the iPhone refuses to open an app from a new developer. Go to **Settings > General > VPN & Device Management**, tap your Apple ID and trust it.
5. Open Cortex. If the Mac has a saved public address (`CORTEX_PUBLIC_URL` or `publicUrl` in `cortex-web-settings`), the app uses it. Otherwise it asks for the HTTPS address and checks that Cortex answers there before saving it.

## Every 7 days

Run `npm run ios:install` again with the iPhone connected and its screen on. Once the phone has been paired, the Mac can usually reach it over Wi-Fi when both are on the same network.

A free Apple ID can have 3 apps installed this way at once.

## Using the app

- Pull down at the top of a page to reload it.
- If the Mac can't be reached, the app says so and offers **Try again** and **Change address**. It retries on its own when you come back to the app.
- Links to other sites open in Safari. Files the page downloads, such as backups and reports, open the share sheet so you can save or send them.
- The status bar follows the page's light or dark theme.

## Overrides

Set these before `npm run ios:install` when the defaults don't fit:

- `CORTEX_IOS_TEAM`: signing team ID, if you have more than one team.
- `CORTEX_IOS_DEVICE`: iPhone UDID, if more than one iPhone is paired.
- `CORTEX_IOS_BUNDLE_ID`: bundle ID, if `com.pablo.cortex.mobile` is taken on your account.
- `CORTEX_PUBLIC_URL`: Mac address to build into the app.

## Development

The Xcode project lives in `ios/`. Run the unit tests with `npm run ios:test`. `npm run brand:generate` writes the app icon along with the other Cortex icons.
