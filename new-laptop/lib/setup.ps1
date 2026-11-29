# Run on the NEW machine, from inside the copied project folder. Safe to re-run:
# every step checks before it changes anything, so after fixing a problem just
# run it again and it picks up where it failed.
param(
  [switch]$Unattended,    # take every default, never prompt (needs an existing .env)
  [switch]$SkipMaigret,   # don't set up Python/maigret for /a OSINT: Username
  [switch]$SkipStartup    # don't register the start-at-login task
)
. (Join-Path $PSScriptRoot 'common.ps1')

$logDir = Join-Path $Root 'new-laptop\logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$logFile = Join-Path $logDir ('setup-{0:yyyyMMdd-HHmmss}.log' -f (Get-Date))
Start-Transcript -Path $logFile | Out-Null

function Finish([int]$code) {
  $fails = Show-Summary
  Write-Host "Full log: $logFile"
  Stop-Transcript | Out-Null
  if ($code -eq 0) { $code = $fails }
  exit $code
}

Write-Host '=== CCN bot - set up on this machine ===' -ForegroundColor Cyan
Write-Host "Project: $Root"
Update-SessionPath

# ---------------------------------------------------------------------------
Write-Step 'Preflight'
if (-not (Test-Path (Join-Path $Root 'package.json'))) {
  Write-Bad "No package.json in $Root. Keep this new-laptop folder inside the project folder."
  Add-Result fail 'Preflight' 'not inside the project'; Finish 1
}
if ($Root -match '\\OneDrive[^\\]*\\') {
  Write-Warn 'This folder is inside OneDrive. OneDrive locks and re-uploads the SQLite database'
  Write-Note 'while the bot writes to it, which can corrupt it. Move the project to e.g. C:\Bots\'
  Write-Note 'and run this again from there.'
  Add-Result warn 'Location' 'inside OneDrive'
  if (-not (Ask-YesNo 'Continue here anyway?' $false)) { Finish 1 }
} else { Write-Ok 'Not in a OneDrive folder' }

$manifest = $null
$manifestPath = Join-Path $Root 'new-laptop\pack-manifest.json'
if (Test-Path $manifestPath) {
  $manifest = Get-Content -Raw $manifestPath | ConvertFrom-Json
  Write-Ok "Packed from $($manifest.fromMachine) on $($manifest.packedAt) (Node $($manifest.nodeVersion))"
}
if (Test-Path (Join-Path $Root 'node_modules')) {
  $marker = Join-Path $Root 'node_modules\.package-lock.json'
  if (-not (Test-Path $marker)) { Write-Warn 'node_modules looks copied from another machine - it will be reinstalled.' }
}

# ---------------------------------------------------------------------------
Write-Step 'Node.js'
$major = Get-NodeMajor
if ($major -lt 18) {
  if ($major -gt 0) { Write-Warn "Node $major is too old (need 18+)." } else { Write-Note 'Node.js is not installed.' }
  if (-not (Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js LTS')) { Add-Result fail 'Node.js' 'install failed'; Finish 1 }
  $major = Get-NodeMajor
  if ($major -lt 18) {
    Write-Bad 'Node.js still not usable. Install the LTS from https://nodejs.org and run this again.'
    Add-Result fail 'Node.js' 'not found after install'; Finish 1
  }
}
$nodeVer = & node.exe -v
$arch = & node.exe -p 'process.arch'
Write-Ok "Node $nodeVer ($arch)"
Add-Result ok 'Node.js' "$nodeVer $arch"
if ($arch -eq 'arm64') { Write-Warn 'ARM64: better-sqlite3 may need to compile from source. If so, step 4 offers the build tools.' }

# ---------------------------------------------------------------------------
Write-Step 'Configuration (.env and config.json)'
$envPath = Join-Path $Root '.env'
if (-not (Test-Path $envPath)) {
  if ($Unattended) { Write-Bad 'No .env and -Unattended was given.'; Add-Result fail '.env' 'missing'; Finish 1 }
  Write-Warn 'No .env here. Copy it from the old machine, or enter the values now'
  Write-Note '(Discord Developer Portal -> your app -> Bot / General Information).'
  if (-not (Ask-YesNo 'Create .env now?' $true)) { Add-Result fail '.env' 'missing'; Finish 1 }
  $secure = Read-Host '  Bot token (hidden)' -AsSecureString
  $token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  $clientId = Read-Host '  Application (client) ID'
  $guildId = Read-Host '  Server (guild) ID'
  $phrase = -join ((48..57) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
  Set-DotEnvValue $envPath 'DISCORD_TOKEN' $token.Trim()
  Set-DotEnvValue $envPath 'CLIENT_ID' $clientId.Trim()
  Set-DotEnvValue $envPath 'GUILD_ID' $guildId.Trim()
  Set-DotEnvValue $envPath 'DB_PATH' './data/ccn.sqlite'
  Set-DotEnvValue $envPath 'PURGE_ALL_CHANNELS_PHRASE' $phrase
  Write-Ok '.env written (PURGE_ALL_CHANNELS_PHRASE was randomly generated - look in .env)'
}
$envVars = Read-DotEnv $envPath
$envProblems = @()
if ($envVars['DISCORD_TOKEN'] -notmatch '^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$') { $envProblems += 'DISCORD_TOKEN is missing or not token-shaped' }
foreach ($k in 'CLIENT_ID', 'GUILD_ID') {
  if ($envVars[$k] -notmatch '^\d{17,20}$') { $envProblems += "$k is missing or not a Discord ID" }
}
if (-not $envVars['PURGE_ALL_CHANNELS_PHRASE']) { Write-Warn 'PURGE_ALL_CHANNELS_PHRASE is unset - the all-channels purge stays disabled (that is safe).' }
if ($envProblems) {
  $envProblems | ForEach-Object { Write-Bad $_ }
  Add-Result fail '.env' ($envProblems -join '; '); Finish 1
}
Write-Ok '.env has DISCORD_TOKEN, CLIENT_ID and GUILD_ID'

$configPath = Join-Path $Root 'config.json'
try { $null = Get-Content -Raw $configPath | ConvertFrom-Json } catch {
  Write-Bad "config.json is missing or not valid JSON: $($_.Exception.Message)"
  Add-Result fail 'config.json' 'invalid'; Finish 1
}
$placeholders = @(Select-String -Path $configPath -Pattern 'REPLACE_WITH_\w+' -AllMatches | ForEach-Object { $_.Matches.Value } | Sort-Object -Unique)
if ($placeholders) {
  Write-Warn ('config.json still has placeholders: ' + ($placeholders -join ', '))
  Add-Result warn 'config.json' "$($placeholders.Count) placeholder(s)"
} else { Write-Ok 'config.json valid, no placeholders'; Add-Result ok 'Configuration' '.env + config.json' }

# ---------------------------------------------------------------------------
Write-Step 'Project dependencies'
Push-Location $Root
function Test-NativeDeps {
  & node.exe -e "new (require('better-sqlite3'))(':memory:').close()" 2>$null
  return ($LASTEXITCODE -eq 0)
}
$installCmd = if (Test-Path 'package-lock.json') { 'ci' } else { 'install' }
Write-Note "npm $installCmd (compiles better-sqlite3 for this machine)..."
& npm.cmd $installCmd --no-fund --no-audit
if ($LASTEXITCODE -ne 0 -and $installCmd -eq 'ci') {
  Write-Warn 'npm ci failed - retrying with npm install.'
  & npm.cmd install --no-fund --no-audit
}
if (-not (Test-NativeDeps)) {
  Write-Bad 'better-sqlite3 does not load - no prebuilt binary for this Node/CPU, and no compiler.'
  Write-Note 'Fix: Visual Studio Build Tools (C++ workload, several GB) plus Python, then a rebuild.'
  if (Ask-YesNo 'Install the build tools and rebuild now?' $true) {
    Install-WithWinget 'Microsoft.VisualStudio.2022.BuildTools' 'VS 2022 Build Tools (C++)' @('--override', '--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended') | Out-Null
    if (-not (Get-PythonExe)) { Install-WithWinget 'Python.Python.3.13' 'Python 3.13' | Out-Null }
    & npm.cmd rebuild better-sqlite3
  }
  if (-not (Test-NativeDeps)) {
    Write-Note 'Other fix: install an older Node LTS (prebuilt binaries arrive late for brand-new Node).'
    Add-Result fail 'Dependencies' 'better-sqlite3 will not load'; Pop-Location; Finish 1
  }
}
& node.exe -e "require('fs').accessSync(require('ffmpeg-static'))" 2>$null
if ($LASTEXITCODE -ne 0) {
  Write-Warn 'ffmpeg binary missing (its download probably failed) - retrying.'
  & npm.cmd rebuild ffmpeg-static
  & node.exe -e "require('fs').accessSync(require('ffmpeg-static'))" 2>$null
}
if ($LASTEXITCODE -eq 0) { Write-Ok 'better-sqlite3 loads, ffmpeg present'; Add-Result ok 'Dependencies' }
else { Write-Warn '/m Convert will not work until "npm rebuild ffmpeg-static" succeeds.'; Add-Result warn 'Dependencies' 'ffmpeg missing' }
Pop-Location

# ---------------------------------------------------------------------------
Write-Step 'Database'
$dbPath = Get-DbPath $envVars
if (Test-Path -LiteralPath $dbPath) {
  $json = & node.exe (Join-Path $Lib 'db-check.js') $Root $dbPath
  $info = $json | ConvertFrom-Json
  if ($LASTEXITCODE -eq 0) {
    Write-Ok "$dbPath - integrity ok, $($info.users) users"
    if ($manifest -and $null -ne $manifest.dbUsers -and $info.users -lt $manifest.dbUsers) {
      Write-Warn "Fewer users than when packed ($($manifest.dbUsers)) - is this the right copy?"
    }
    Add-Result ok 'Database' "$($info.users) users"
  } else {
    Write-Bad "Database check failed: $json"
    Add-Result fail 'Database' 'integrity check failed'; Finish 1
  }
} else {
  Write-Warn "No database at $dbPath - the bot will create an empty one."
  Write-Note 'If you are moving an existing bot, copy data\ccn.sqlite over first.'
  Add-Result warn 'Database' 'starting empty'
  if (-not (Ask-YesNo 'Start with an empty database?' $false)) { Finish 1 }
}

# ---------------------------------------------------------------------------
Write-Step 'pm2'
if (-not (Get-Pm2)) {
  & npm.cmd install -g pm2 --no-fund --no-audit
  Update-SessionPath
}
$pm2 = Get-Pm2
if (-not $pm2) { Write-Bad 'pm2 did not install - see npm output above.'; Add-Result fail 'pm2' 'install failed'; Finish 1 }
Write-Ok "pm2 $(& $pm2 -v 2>$null | Select-Object -Last 1)"
Add-Result ok 'pm2'

# ---------------------------------------------------------------------------
Write-Step 'Python + maigret (for /a OSINT: Username - optional)'
$wantMaigret = -not $SkipMaigret
if ($wantMaigret -and $manifest -and -not $manifest.hadMaigret) {
  $wantMaigret = Ask-YesNo 'The old machine did not have maigret. Set it up here anyway?' $false
} elseif ($wantMaigret) {
  $wantMaigret = Ask-YesNo 'Set up maigret?' $true
}
if ($wantMaigret) {
  $py = Get-PythonExe
  if (-not $py) {
    Install-WithWinget 'Python.Python.3.13' 'Python 3.13' | Out-Null
    $py = Get-PythonExe
  }
  if ($py) {
    & $py -c 'import maigret' 2>$null
    if ($LASTEXITCODE -ne 0) { & $py -m pip install --user --upgrade --disable-pip-version-check maigret }
    & $py -c 'import maigret' 2>$null
  }
  if ($py -and $LASTEXITCODE -eq 0) {
    # Pin the interpreter: pm2 runs with whatever PATH it started with, which
    # may not find this Python (or may find a different one).
    Set-DotEnvValue $envPath 'MAIGRET_PYTHON' $py
    Write-Ok "maigret ready; MAIGRET_PYTHON=$py written to .env"
    Add-Result ok 'maigret' $py
  } else {
    Write-Warn 'maigret is not set up - OSINT: Username will fail until it is. Everything else works.'
    Add-Result warn 'maigret' 'not installed'
  }
} else { Add-Result skip 'maigret' }

# ---------------------------------------------------------------------------
Write-Step 'Making sure only ONE copy of the bot runs'
if ($manifest -and $manifest.oldBotStopped) {
  Write-Ok 'Pack recorded the old machine bot as stopped.'
} else {
  Write-Note 'If the bot is still running anywhere else on this token, both copies answer every'
  Write-Note 'command and double-post every sweep. Stop it there first (bot.bat option 4).'
  if (-not (Ask-YesNo 'Is the bot stopped on every other machine?' $true)) {
    Add-Result fail 'Single instance' 'old copy still running'; Finish 1
  }
}

# ---------------------------------------------------------------------------
Write-Step 'Registering slash commands'
Push-Location $Root
& npm.cmd run deploy-commands
$deployRc = $LASTEXITCODE
Pop-Location
if ($deployRc -ne 0) {
  Write-Bad 'deploy-commands failed - usually a wrong token/CLIENT_ID/GUILD_ID, or no internet.'
  Add-Result fail 'Slash commands' "exit $deployRc"; Finish 1
}
Write-Ok 'Registered'; Add-Result ok 'Slash commands'

# ---------------------------------------------------------------------------
Write-Step 'Starting the bot and waiting for it to log in'
$defaultOut = Join-Path $env:USERPROFILE ".pm2\logs\$BotName-out.log"
$defaultErr = Join-Path $env:USERPROFILE ".pm2\logs\$BotName-error.log"
$outStart = Get-FileLength $defaultOut
$errStart = Get-FileLength $defaultErr
if (Get-BotProcess) { & $pm2 restart $BotName --update-env | Out-Null }
else { & $pm2 start (Join-Path $Root 'ecosystem.config.js') | Out-Null }

$loggedIn = $false; $errText = ''
$deadline = (Get-Date).AddSeconds(60)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  $p = Get-BotProcess
  $outLog = if ($p -and $p.out) { $p.out } else { $defaultOut }
  $errLog = if ($p -and $p.err) { $p.err } else { $defaultErr }
  $outText = Read-FileFrom $outLog $(if ($outLog -eq $defaultOut) { $outStart } else { 0 })
  $errText = Read-FileFrom $errLog $(if ($errLog -eq $defaultErr) { $errStart } else { 0 })
  if ($outText -match 'Logged in as (.+?)\.') { $loggedIn = $true; $tag = $Matches[1]; break }
  if ($errText -match 'TokenInvalid|invalid token|disallowed intents') { break }
}
if ($loggedIn) {
  & $pm2 save | Out-Null
  Write-Ok "Logged in as $tag - saved to pm2"
  Add-Result ok 'Bot running' $tag
} else {
  Write-Bad 'The bot did not log in within 60 seconds.'
  if ($errText -match 'disallowed intents') {
    Write-Note 'Discord rejected the intents: enable Server Members, Message Content and Presence'
    Write-Note 'under Developer Portal -> your app -> Bot -> Privileged Gateway Intents.'
  } elseif ($errText -match 'TokenInvalid|invalid token') {
    Write-Note 'Discord rejected the token. Reset it in the Developer Portal and update .env.'
  } elseif ($errText) {
    Write-Note 'Last error output:'
    ($errText -split "`r?`n" | Where-Object { $_ } | Select-Object -Last 15) | ForEach-Object { Write-Note "  $_" }
  }
  Write-Note "More: $pm2 logs $BotName"
  Add-Result fail 'Bot running' 'no login within 60s'
}

# ---------------------------------------------------------------------------
Write-Step 'Starting automatically after a reboot'
if ($SkipStartup) { Add-Result skip 'Autostart' }
else {
  # Task Scheduler instead of pm2-windows-startup: it's visible in Task
  # Scheduler, and unlike schtasks' defaults it still fires on battery power.
  try {
    Register-BotAutostart
    Write-Ok "Task Scheduler entry '$TaskName' runs pm2 resurrect 30s after you log in"
    Add-Result ok 'Autostart' $TaskName
  } catch {
    Write-Warn "Could not register the task: $($_.Exception.Message)"
    Write-Note "An existing '$TaskName' made from an admin window can only be replaced as admin:"
    Write-Note 'run bot.bat and pick 6 (it asks for admin once).'
    Add-Result warn 'Autostart' 'not registered - run bot.bat, option 6'
  }
  Write-Note 'Windows still needs you to log in after a reboot. For hands-off restarts, turn on'
  Write-Note 'automatic sign-in (Settings -> Accounts -> Sign-in options) - your call.'
}

# ---------------------------------------------------------------------------
Write-Step 'Laptop power and network'
$sleep = Get-AcSleepSeconds
if ($null -ne $sleep -and $sleep -gt 0) {
  Write-Warn "This laptop sleeps after $([int]($sleep / 60)) min on AC power, which takes the bot offline."
  if (Ask-YesNo 'Never sleep while plugged in?' $true) {
    & powercfg.exe /change standby-timeout-ac 0
    Write-Ok 'Sleep on AC power set to Never'
    Add-Result ok 'Power' 'never sleeps on AC'
  } else { Add-Result warn 'Power' "sleeps after $([int]($sleep / 60)) min on AC" }
} elseif ($null -ne $sleep) { Write-Ok 'Never sleeps on AC power'; Add-Result ok 'Power' }
Write-Note 'Also check what closing the lid does (Control Panel -> Power Options -> Choose what'
Write-Note 'closing the lid does) if the laptop will run with the lid shut.'

$routerDns = @(Get-RouterDnsServers)
if ($routerDns.Count) { Show-DnsAdvice $routerDns; Add-Result warn 'DNS' 'router DNS (see above)' }
else { Write-Ok 'DNS is not going through the router'; Add-Result ok 'DNS' }

Write-Host ''
Write-Host 'Day to day: bot.bat in the project folder (start, stop, register commands, health check).'
Finish 0
