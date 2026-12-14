# Read-only health check. Changes nothing; safe to run while the bot is up.
# Exit code = number of failed checks.
. (Join-Path $PSScriptRoot 'common.ps1')
Update-SessionPath

Write-Host '=== CCN bot - health check ===' -ForegroundColor Cyan
Write-Host "Project: $Root"

Write-Step 'Tools'
$major = Get-NodeMajor
if ($major -ge 18) { Write-Ok "Node $(& node.exe -v)"; Add-Result ok 'Node.js' }
else { Write-Bad 'Node 18+ not found'; Add-Result fail 'Node.js' 'missing or too old' }
$pm2 = Get-Pm2
if ($pm2) { Write-Ok 'pm2 installed'; Add-Result ok 'pm2' } else { Write-Bad 'pm2 not installed'; Add-Result fail 'pm2' 'missing' }

Write-Step 'Dependencies'
if ($major -ge 18) {
  Push-Location $Root
  & node.exe -e "new (require('better-sqlite3'))(':memory:').close()" 2>$null
  $sqliteOk = ($LASTEXITCODE -eq 0)
  & node.exe -e "require('fs').accessSync(require('ffmpeg-static'))" 2>$null
  $ffmpegOk = ($LASTEXITCODE -eq 0)
  Pop-Location
  if ($sqliteOk) { Write-Ok 'better-sqlite3 loads' } else { Write-Bad 'better-sqlite3 does not load - run setup again' }
  if ($ffmpegOk) { Write-Ok 'ffmpeg present' } else { Write-Warn 'ffmpeg missing - /m Convert will fail' }
  Add-Result $(if (-not $sqliteOk) { 'fail' } elseif (-not $ffmpegOk) { 'warn' } else { 'ok' }) 'Dependencies'
}

Write-Step 'Configuration'
$envVars = Read-DotEnv (Join-Path $Root '.env')
$missing = @('DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID' | Where-Object { -not $envVars[$_] })
if ($missing) { Write-Bad ('.env missing: ' + ($missing -join ', ')); Add-Result fail '.env' ($missing -join ', ') }
else { Write-Ok '.env has the required keys'; Add-Result ok '.env' }
$placeholders = @(Select-String -Path (Join-Path $Root 'config.json') -Pattern 'REPLACE_WITH_\w+' -AllMatches -ErrorAction SilentlyContinue)
if ($placeholders) { Write-Warn "config.json has $($placeholders.Count) REPLACE_WITH_ placeholder line(s)"; Add-Result warn 'config.json' 'placeholders' }
else { Add-Result ok 'config.json' }

Write-Step 'Database'
$dbPath = Get-DbPath $envVars
if (Test-Path -LiteralPath $dbPath) {
  $json = & node.exe (Join-Path $Lib 'db-check.js') $Root $dbPath --readonly
  if ($LASTEXITCODE -eq 0) { $info = $json | ConvertFrom-Json; Write-Ok "integrity ok, $($info.users) users, $([math]::Round((Get-Item -LiteralPath $dbPath).Length / 1KB)) KB"; Add-Result ok 'Database' }
  else { Write-Bad "check failed: $json"; Add-Result fail 'Database' $json }
} else { Write-Warn "no database at $dbPath yet"; Add-Result warn 'Database' 'not created yet' }

Write-Step 'Bot process'
$p = Get-BotProcess
if (-not $p) { Write-Bad 'not in pm2 - run bot.bat, option 1'; Add-Result fail 'Bot process' 'not in pm2' }
elseif ($p.status -ne 'online') { Write-Bad "pm2 status: $($p.status)"; Add-Result fail 'Bot process' $p.status }
else {
  $up = (Get-Date) - ([DateTimeOffset]::FromUnixTimeMilliseconds([long]$p.uptime).LocalDateTime)
  Write-Ok ("online for {0:%d}d {0:hh}h {0:mm}m, {1} restart(s)" -f $up, $p.restarts)
  Add-Result $(if ($p.restarts -gt 20) { 'warn' } else { 'ok' }) 'Bot process' "$($p.restarts) restarts"
  # The bot raises itself to High at startup (src/lib/priority.js).
  $prio = (Get-Process -Id $p.pid -ErrorAction SilentlyContinue).PriorityClass
  if ("$prio" -in 'BelowNormal', 'Idle') { Write-Warn "running at $prio priority - games will starve it; run bot.bat, option 1"; Add-Result warn 'Bot priority' "$prio" }
  elseif ($prio) { Write-Ok "priority: $prio"; Add-Result ok 'Bot priority' }
}
if ($p -and $p.err -and (Test-Path -LiteralPath $p.err)) {
  $tail = Get-Content -LiteralPath $p.err -Tail 3000
  $patterns = [ordered]@{
    'DNS failures (ENOTFOUND/EAI_AGAIN)' = 'ENOTFOUND|EAI_AGAIN'
    'Router cert errors (CERT_HAS_EXPIRED)' = 'CERT_HAS_EXPIRED|certificate has expired'
    'Handshake timeouts' = 'handshake has timed out'
    'Unknown interaction (10062)' = '10062|Unknown interaction'
  }
  foreach ($k in $patterns.Keys) {
    $n = @($tail | Select-String -Pattern $patterns[$k]).Count
    if ($n) { Write-Warn "$n x $k in the last 3000 error-log lines" }
  }
}

Write-Step 'Autostart'
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
  $onBattery = -not $task.Settings.DisallowStartIfOnBatteries
  Write-Ok "'$TaskName' registered ($($task.State))"
  if (-not $onBattery) { Write-Warn 'it will NOT start on battery - run bot.bat, option 6' }
  $lowPriority = $task.Settings.Priority -gt 6
  if ($lowPriority) { Write-Warn "starts pm2 at low priority ($($task.Settings.Priority)) - run bot.bat, option 6" }
  Add-Result $(if ($onBattery -and -not $lowPriority) { 'ok' } else { 'warn' }) 'Autostart'
} else { Write-Warn "no '$TaskName' task - the bot won't come back after a reboot"; Add-Result warn 'Autostart' 'not registered' }

Write-Step 'Optional: maigret'
$py = if ($envVars['MAIGRET_PYTHON']) { $envVars['MAIGRET_PYTHON'] } else { Get-PythonExe }
if ($py) { & $py -c 'import maigret' 2>$null }
if ($py -and $LASTEXITCODE -eq 0) { Write-Ok "maigret importable from $py"; Add-Result ok 'maigret' }
else { Write-Note 'maigret not available - only /a OSINT: Username is affected'; Add-Result skip 'maigret' }

Write-Step 'Power and network'
$sleep = Get-AcSleepSeconds
if ($null -ne $sleep -and $sleep -gt 0) { Write-Warn "sleeps after $([int]($sleep / 60)) min on AC power"; Add-Result warn 'Power' 'sleeps on AC' }
elseif ($null -ne $sleep) { Write-Ok 'never sleeps on AC power'; Add-Result ok 'Power' }
$routerDns = @(Get-RouterDnsServers)
if ($routerDns.Count) { Show-DnsAdvice $routerDns; Add-Result warn 'DNS' 'router DNS' } else { Write-Ok 'DNS not via router'; Add-Result ok 'DNS' }
try {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $null = Resolve-DnsName gateway.discord.gg -Type A -DnsOnly -ErrorAction Stop
  Write-Ok "gateway.discord.gg resolves ($($sw.ElapsedMilliseconds) ms)"
} catch { Write-Bad "gateway.discord.gg does not resolve: $($_.Exception.Message)"; Add-Result fail 'Discord reachability' 'DNS lookup failed' }

$fails = Show-Summary
exit $fails
