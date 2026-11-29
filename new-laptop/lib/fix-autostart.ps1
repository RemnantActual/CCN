# Replaces the start-at-login task with setup.ps1's settings (runs on battery,
# 30s delay). Run elevated: bot.bat option 6 relaunches itself as admin. The
# task still runs as the normal user with limited rights - admin is only
# needed to overwrite a task that was first created from an admin window.
. (Join-Path $PSScriptRoot 'common.ps1')

Write-Host "=== CCN bot - re-register '$TaskName' ===" -ForegroundColor Cyan
try {
  Register-BotAutostart
  $t = Get-ScheduledTask -TaskName $TaskName
  Write-Ok "Registered for $($t.Principal.UserId), runs $($t.Actions[0].Execute)"
  Write-Ok ('Starts on battery: {0}; stops on battery: {1}; delay: {2}' -f (-not $t.Settings.DisallowStartIfOnBatteries), $t.Settings.StopIfGoingOnBatteries, $t.Triggers[0].Delay)
  exit 0
} catch {
  Write-Bad $_.Exception.Message
  exit 1
}
