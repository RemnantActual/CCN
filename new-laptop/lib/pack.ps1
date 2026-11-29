# Run on the OLD machine. Stops the bot, copies the project (minus anything
# machine-specific) to a USB stick or folder, verifies the database copy, and
# makes sure the old machine won't keep running a second bot on the same token.
param(
  [string]$Destination,
  [switch]$KeepRunning,   # restart the bot here afterwards (testing a pack, not moving)
  [switch]$Unattended
)
. (Join-Path $PSScriptRoot 'common.ps1')

Write-Host '=== CCN bot - pack this machine for a move ===' -ForegroundColor Cyan
Write-Host "Project: $Root"

Write-Step 'Checking the project'
foreach ($f in 'package.json', '.env', 'config.json') {
  if (-not (Test-Path (Join-Path $Root $f))) { Write-Bad "$f is missing from $Root"; exit 1 }
}
$envVars = Read-DotEnv (Join-Path $Root '.env')
$dbPath = Get-DbPath $envVars
if (-not $dbPath.StartsWith($Root, [StringComparison]::OrdinalIgnoreCase)) {
  Write-Warn "DB_PATH points outside the project ($dbPath) - it won't be copied. Copy it by hand."
}
Write-Ok 'package.json, .env and config.json present'

Write-Step 'Choosing where to copy it'
if (-not $Destination) {
  $usb = @(Get-Volume -ErrorAction SilentlyContinue | Where-Object { $_.DriveType -eq 'Removable' -and $_.DriveLetter } | Sort-Object DriveLetter)
  $suggest = if ($usb.Count) { "$($usb[0].DriveLetter):\CCN v0" } else { '' }
  if ($usb.Count) { Write-Note ('Removable drives: ' + (($usb | ForEach-Object { "$($_.DriveLetter): $($_.FileSystemLabel)" }) -join ', ')) }
  if ($Unattended -and $suggest) { $Destination = $suggest }
  else {
    $prompt = if ($suggest) { "  Copy to [$suggest]" } else { '  Copy to (folder path)' }
    $Destination = Read-Host $prompt
    if ([string]::IsNullOrWhiteSpace($Destination)) { $Destination = $suggest }
  }
}
if ([string]::IsNullOrWhiteSpace($Destination)) { Write-Bad 'No destination given.'; exit 1 }
$Destination = [IO.Path]::GetFullPath($Destination.Trim('"'))
if ($Destination.StartsWith($Root, [StringComparison]::OrdinalIgnoreCase)) { Write-Bad 'Destination is inside the project folder.'; exit 1 }
if ((Test-Path $Destination) -and (Get-ChildItem -LiteralPath $Destination -Force | Select-Object -First 1)) {
  if (-not (Ask-YesNo "$Destination isn't empty. Overwrite matching files in it?" $false)) { exit 1 }
}
Write-Ok "Destination: $Destination"

Write-Step 'Stopping the bot so the database is copied in a consistent state'
$proc = Get-BotProcess
if ($proc) {
  & (Get-Pm2) stop $BotName | Out-Null
  Start-Sleep -Seconds 2
  Write-Ok "Stopped (was $($proc.status))"
} else {
  Write-Note 'Bot is not known to pm2 here - nothing to stop.'
}

Write-Step 'Copying files (node_modules is skipped - it is rebuilt on the new machine)'
$excludeDirs = @(
  (Join-Path $Root 'node_modules'),
  (Join-Path $Root 'new-laptop\logs')
)
& robocopy.exe $Root $Destination /E /XD @excludeDirs /XF '*.log' /R:1 /W:1 /NFL /NDL /NP /NJH
$rc = $LASTEXITCODE
if ($rc -ge 8) { Write-Bad "robocopy failed (exit $rc) - see above."; Add-Result fail 'Copy' "robocopy exit $rc" }
else { Write-Ok 'Copied'; Add-Result ok 'Copy' $Destination }

Write-Step 'Verifying the copied database'
$dbCopy = $null
if ($dbPath.StartsWith($Root, [StringComparison]::OrdinalIgnoreCase)) {
  $dbCopy = Join-Path $Destination $dbPath.Substring($Root.Length).TrimStart('\')
}
$dbInfo = $null
if ($dbCopy -and (Test-Path -LiteralPath $dbCopy)) {
  $json = & node.exe (Join-Path $Lib 'db-check.js') $Root $dbCopy --checkpoint
  $dbInfo = $json | ConvertFrom-Json
  if ($LASTEXITCODE -eq 0) {
    Write-Ok "integrity ok, $($dbInfo.tables) tables, $($dbInfo.users) users (WAL folded into the main file)"
    Add-Result ok 'Database copy' "$($dbInfo.users) users"
  } else {
    Write-Bad "Database check failed: $json"
    Add-Result fail 'Database copy' $json
  }
} else {
  Write-Warn 'No database file found to copy - the new machine will start with an empty one.'
  Add-Result warn 'Database copy' 'none found'
}

$py = Get-PythonExe
$hasMaigret = $false
if ($py) { & $py -c 'import maigret' 2>$null; $hasMaigret = ($LASTEXITCODE -eq 0) }

Write-Step 'Deciding what happens to the bot on THIS machine'
$oldStopped = $true
if ($KeepRunning -and $proc) {
  & (Get-Pm2) restart $BotName | Out-Null
  $oldStopped = $false
  Write-Warn 'Bot restarted here (-KeepRunning). Stop it before starting the new machine,'
  Write-Note 'or both copies will answer every command and double-post every sweep.'
} elseif ($proc) {
  Write-Note 'Two copies on the same token both answer every command and double-post every sweep,'
  Write-Note 'so the default is to take it out of pm2 here (bot.bat option 1 brings it back any time).'
  if (Ask-YesNo 'Leave the bot OFF on this machine?' $true) {
    & (Get-Pm2) delete $BotName | Out-Null
    & (Get-Pm2) save --force | Out-Null
    Write-Ok 'Removed from pm2 here, so a reboot will not bring it back.'
  } else {
    & (Get-Pm2) restart $BotName | Out-Null
    $oldStopped = $false
    Write-Warn 'Bot restarted here. Stop it (bot.bat option 4) before starting the new machine.'
  }
}
Add-Result $(if ($oldStopped) { 'ok' } else { 'warn' }) 'Old machine bot' $(if ($oldStopped) { 'off' } else { 'still running - stop it before the new one starts' })

$manifest = [ordered]@{
  packedAt      = (Get-Date).ToString('s')
  fromMachine   = $env:COMPUTERNAME
  fromPath      = $Root
  nodeVersion   = (& node.exe -v)
  pythonPath    = $py
  hadMaigret    = $hasMaigret
  envKeys       = @($envVars.Keys)
  dbUsers       = $(if ($dbInfo) { $dbInfo.users } else { $null })
  oldBotStopped = $oldStopped
}
$manifestPath = Join-Path $Destination 'new-laptop\pack-manifest.json'
New-Item -ItemType Directory -Force (Split-Path $manifestPath) | Out-Null
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json))
Write-Ok "Wrote $manifestPath"

$fails = Show-Summary
Write-Host 'Next: on the new laptop, copy the folder somewhere NOT synced by OneDrive'
Write-Host '(e.g. C:\Bots\CCN v0), then double-click new-laptop\2-setup-new-laptop.bat.'
Write-Host 'The .env on that stick holds the bot token - wipe the stick when you are done.' -ForegroundColor Yellow
exit $fails
