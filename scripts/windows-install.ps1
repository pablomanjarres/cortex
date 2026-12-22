# Runs on the Windows computer, sent there by windows-install.sh.
# Swaps in the new version and starts it. If it does not answer, the previous version comes back.
param(
  [Parameter(Mandatory)][string]$Archive,
  # Tailscale ID of the computer to sync with. Only used when this one is not paired yet.
  [string]$Peer
)
$ErrorActionPreference = 'Stop'
$app = Join-Path $env:LOCALAPPDATA 'Programs\Cortex'
$next = "$app.next"
$previous = "$app.previous"
$exe = Join-Path $app 'Cortex.exe'
$task = 'Cortex Desktop'

# A laptop that falls asleep halfway would be left without a working app.
# 0x80000001 keeps the system awake until this script ends.
Add-Type -Namespace Win -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[Win.Power]::SetThreadExecutionState([uint32]2147483649) | Out-Null

function Remove-Folder($path) {
  if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
}

# Windows can hold a file for a moment after its app stops.
function Move-Folder($from, $to) {
  for ($try = 1; ; $try++) {
    try { Move-Item -LiteralPath $from $to; return } catch { if ($try -ge 10) { throw } }
    Start-Sleep -Seconds 1
  }
}

function Stop-Cortex {
  for ($try = 0; $try -lt 20; $try++) {
    $running = @(Get-Process -Name Cortex -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })
    if (-not $running) { return }
    # Records are written whole or not at all, so stopping the app cannot cut one short.
    $running | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
  }
  throw 'Cortex is still running'
}

function Start-Cortex {
  Start-ScheduledTask -TaskName $task
  for ($try = 0; $try -lt 30; $try++) {
    try {
      if (@(Invoke-RestMethod 'http://127.0.0.1:3456/api/data/keys' -TimeoutSec 3).Count) { return $true }
    } catch { Start-Sleep -Seconds 1 }
  }
  $false
}

function Register-Cortex {
  if (-not (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue)) {
    $user = "$env:USERDOMAIN\$env:USERNAME"
    Register-ScheduledTask -TaskName $task `
      -Action (New-ScheduledTaskAction -Execute $exe -Argument '--background' -WorkingDirectory $app) `
      -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $user) `
      -Principal (New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive) `
      -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0) | Out-Null
  }
  $shortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Cortex.lnk'
  if (-not (Test-Path -LiteralPath $shortcut)) {
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    $link.TargetPath = $exe
    $link.WorkingDirectory = $app
    $link.Save()
  }
  $pairing = Join-Path $env:APPDATA 'Cortex\desktop-peer.json'
  if ($Peer -and -not (Test-Path -LiteralPath $pairing)) {
    New-Item -ItemType Directory -Force (Split-Path $pairing) | Out-Null
    [IO.File]::WriteAllText($pairing, (@{ id = $Peer } | ConvertTo-Json -Compress))
  }
}

Remove-Folder $next
New-Item -ItemType Directory $next | Out-Null
tar.exe -xf $Archive -C $next
if ($LASTEXITCODE -or -not (Test-Path -LiteralPath (Join-Path $next 'Cortex.exe'))) { throw 'The archive did not unpack' }

$replacing = Test-Path -LiteralPath $exe
$swapped = $false
Stop-Cortex
try {
  if ($replacing) {
    Remove-Folder $previous
    Move-Folder $app $previous
  }
  Move-Folder $next $app
  $swapped = $true
  Register-Cortex
  if (Start-Cortex) { 'Cortex is running'; exit 0 }
  'The new version did not answer.'
} catch { "The update stopped: $_" }

if ($replacing) {
  Stop-Cortex
  # The old app may still be in place when the move itself failed.
  if ($swapped -or -not (Test-Path -LiteralPath $exe)) {
    # Renamed, not deleted: a file that cannot be deleted must not keep the old app away.
    $failed = "$app.failed-$PID"
    if (Test-Path -LiteralPath $app) { Move-Folder $app $failed }
    Move-Folder $previous $app
    try { Remove-Folder $failed } catch { "Left the failed version in $failed" }
  }
  if (Start-Cortex) { 'The previous version is running again.'; exit 1 }
}
'Cortex did not answer'
exit 1
