# Cortex on Windows

The Windows app keeps its own encrypted copy of your records, so it works while the Mac is off. When both computers are on, it syncs with the Cortex on your Mac over Tailscale.

## What you need

- A Mac running Cortex, with this repository on it.
- An x64 Windows computer with OpenSSH Server and a key that signs in from the Mac. Tested on Windows 11.
- Tailscale on both computers, in the same network.

## Install or update

Sign in to Windows, then run this on the Mac:

```bash
CORTEX_WINDOWS_HOST=my-laptop npm run windows:install
```

`my-laptop` is the name you use with `ssh`. The script builds the app, copies it over and starts it. Cortex then opens in the system tray each time you sign in to Windows. The first install also pairs the two computers and copies every record from the Mac. The Mac accepts synced records only from the paired computer.

Run the same command to update. The previous version stays beside the new one and comes back if the new one doesn't answer.

Update the Mac app as well. If the Mac is behind, ordinary records keep syncing, and the tray says the other computer needs an update. The work timer and media wait until it has one.

## Syncing

Cortex looks for the Mac every two minutes and exchanges what changed.

- Edits to different parts of a record are combined. If you check off one habit on each computer, both count.
- If both computers changed the same part, each keeps its own copy. The tray menu lists the record under **Changed on both computers**, and you pick the copy to keep.
- Images and files copy both ways. Deleting one only removes it from that computer.

## What still needs the Mac

- **Editing the calendar.** Windows shows a saved copy of Apple Calendar, from the start of last year to the end of the year after next. It refreshes every 30 minutes while the Mac is on.
- **Alerts.** Deadline and gym rest alerts come from the Mac.
- **Your phone.** The iPhone app and phone pages connect to the Mac.
- **Collected data.** Cloud costs and research stay as they were at the last sync.
