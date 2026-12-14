# Shared helpers for the new-laptop scripts. Dot-source this; it sets $Root
# (the project folder, one level above new-laptop\) and $BotName.
#
# Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less scripts as
# the ANSI codepage, so any fancy character turns into mojibake or a parse error.

$ErrorActionPreference = 'Continue'   # 'Stop' turns npm's stderr warnings into fatal errors on 5.1
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Lib = $PSScriptRoot
$BotName = 'classified-ccn-bot'
$TaskName = 'CCN-Bot-Resurrect'

$script:Results = New-Object System.Collections.ArrayList
$script:StepNo = 0

function Write-Step([string]$title) {
  $script:StepNo++
  Write-Host ''
  Write-Host ("[{0}] {1}" -f $script:StepNo, $title) -ForegroundColor Cyan
}
function Write-Ok([string]$msg)   { Write-Host "  OK    $msg" -ForegroundColor Green }
function Write-Note([string]$msg) { Write-Host "        $msg" }
function Write-Warn([string]$msg) { Write-Host "  WARN  $msg" -ForegroundColor Yellow }
function Write-Bad([string]$msg)  { Write-Host "  FAIL  $msg" -ForegroundColor Red }

# Record a line for the end-of-run summary. $level is ok / warn / fail / skip.
function Add-Result([string]$level, [string]$what, [string]$detail = '') {
  [void]$script:Results.Add([pscustomobject]@{ Level = $level; What = $what; Detail = $detail })
}

function Show-Summary {
  Write-Host ''
  Write-Host '================ Summary ================' -ForegroundColor Cyan
  foreach ($r in $script:Results) {
    $color = switch ($r.Level) { 'ok' { 'Green' } 'warn' { 'Yellow' } 'fail' { 'Red' } default { 'DarkGray' } }
    $line = '  {0,-5} {1}' -f $r.Level.ToUpper(), $r.What
    if ($r.Detail) { $line += " - $($r.Detail)" }
    Write-Host $line -ForegroundColor $color
  }
  Write-Host ''
  return @($script:Results | Where-Object { $_.Level -eq 'fail' }).Count
}

function Ask-YesNo([string]$question, [bool]$default = $true) {
  if ($script:Unattended) { return $default }
  $hint = if ($default) { '[Y/n]' } else { '[y/N]' }
  $answer = Read-Host "  $question $hint"
  if ([string]::IsNullOrWhiteSpace($answer)) { return $default }
  return $answer.Trim().ToLower().StartsWith('y')
}

# Re-read PATH from the registry so tools winget/npm just installed are usable
# in this same window - no "close this window and run it again" dance.
function Update-SessionPath {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user;$env:APPDATA\npm"
}

function Test-Command([string]$name) {
  return [bool](Get-Command $name -CommandType Application -ErrorAction SilentlyContinue)
}

function Get-NodeMajor {
  if (-not (Test-Command 'node.exe')) { return 0 }
  $v = & node.exe -p 'process.versions.node' 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $v) { return 0 }
  return [int]($v.Split('.')[0])
}

# A real Python interpreter's full path, or $null. Skips the WindowsApps
# python.exe stub, which just opens the Microsoft Store.
function Get-PythonExe {
  foreach ($try in @(@('py.exe', '-3'), @('python.exe'))) {
    $cmd = Get-Command $try[0] -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cmd -or $cmd.Source -like '*\WindowsApps\*') { continue }
    $pyArgs = @($try | Select-Object -Skip 1) + @('-c', 'import sys; print(sys.executable)')
    $out = & $cmd.Source @pyArgs 2>$null | Select-Object -Last 1
    if ($LASTEXITCODE -eq 0 -and $out -and (Test-Path $out.Trim())) { return $out.Trim() }
  }
  return $null
}

function Install-WithWinget([string]$id, [string]$label, [string[]]$extra = @()) {
  if (-not (Test-Command 'winget.exe')) {
    Write-Bad "winget isn't available, so $label can't be installed automatically."
    Write-Note 'Install "App Installer" from the Microsoft Store, or install it by hand, then re-run.'
    return $false
  }
  Write-Note "Installing $label with winget (a UAC prompt may appear)..."
  & winget.exe install --id $id --exact --silent --accept-package-agreements --accept-source-agreements @extra
  # -1978335189 = "already installed / no newer version": fine for our purposes.
  $ok = ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq -1978335189)
  Update-SessionPath
  return $ok
}

function Read-DotEnv([string]$path) {
  $h = [ordered]@{}
  if (-not (Test-Path -LiteralPath $path)) { return $h }
  foreach ($line in Get-Content -LiteralPath $path) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
      $v = $Matches[2].Trim()
      if ($v.Length -ge 2 -and ($v[0] -eq $v[-1]) -and ($v[0] -eq '"' -or $v[0] -eq "'")) { $v = $v.Substring(1, $v.Length - 2) }
      $h[$Matches[1]] = $v
    }
  }
  return $h
}

# Replace KEY=... in place (or append it), leaving every other line untouched.
function Set-DotEnvValue([string]$path, [string]$key, [string]$value) {
  $lines = @()
  if (Test-Path -LiteralPath $path) { $lines = @(Get-Content -LiteralPath $path) }
  $out = New-Object System.Collections.Generic.List[string]
  $found = $false
  foreach ($l in $lines) {
    if ($l -match "^\s*$([regex]::Escape($key))\s*=") { $out.Add("$key=$value"); $found = $true } else { $out.Add($l) }
  }
  if (-not $found) { $out.Add("$key=$value") }
  [IO.File]::WriteAllLines($path, $out.ToArray())   # UTF-8, no BOM - dotenv chokes on a BOM'd first key
}

function Get-DbPath([hashtable]$envVars) {
  $p = if ($envVars -and $envVars['DB_PATH']) { $envVars['DB_PATH'] } else { './data/ccn.sqlite' }
  if ([IO.Path]::IsPathRooted($p)) { return $p }
  return [IO.Path]::GetFullPath((Join-Path $Root $p))
}

function Get-Pm2 {
  $p = Join-Path $env:APPDATA 'npm\pm2.cmd'
  if (Test-Path $p) { return $p }
  $c = Get-Command pm2.cmd -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.Source }
  return $null
}

# The bot's pm2 entry as { status, restarts, uptime, out, err } or $null.
# Parsed by node, not ConvertFrom-Json: PowerShell 5.1 rejects pm2's JSON when
# env keys differ only by case.
function Get-BotProcess {
  $pm2 = Get-Pm2
  if (-not $pm2 -or -not (Test-Command 'node.exe')) { return $null }
  $json = & $pm2 jlist 2>$null | & node.exe (Join-Path $Lib 'pm2-status.js') $BotName
  if (-not $json -or $json -eq 'null') { return $null }
  return ($json | ConvertFrom-Json)
}

# Text appended to $path after byte $offset (pm2 holds its logs open, so share).
function Read-FileFrom([string]$path, [long]$offset = 0) {
  if (-not (Test-Path -LiteralPath $path)) { return '' }
  $fs = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite, Delete')
  try {
    if ($offset -gt $fs.Length) { $offset = 0 }
    [void]$fs.Seek($offset, 'Begin')
    return (New-Object IO.StreamReader($fs)).ReadToEnd()
  } finally { $fs.Dispose() }
}

function Get-FileLength([string]$path) {
  if (Test-Path -LiteralPath $path) { return (Get-Item -LiteralPath $path).Length }
  return 0
}

# IPv4 DNS servers on connected adapters that are private (i.e. the router) -
# the root cause of this bot's past "application did not respond" outages.
function Get-RouterDnsServers {
  $hits = @()
  try {
    $up = Get-NetAdapter -ErrorAction Stop | Where-Object Status -eq 'Up'
    foreach ($a in $up) {
      $servers = (Get-DnsClientServerAddress -InterfaceIndex $a.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue).ServerAddresses
      foreach ($s in $servers) {
        if ($s -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)') { $hits += [pscustomobject]@{ Adapter = $a.Name; Server = $s } }
      }
    }
  } catch { }
  return $hits
}

function Show-DnsAdvice($hits) {
  Write-Warn ('DNS goes through the router (' + (($hits | ForEach-Object { "$($_.Adapter): $($_.Server)" }) -join ', ') + ').')
  Write-Note 'On the old machine that caused gateway drops, CERT_HAS_EXPIRED storms and'
  Write-Note '"The application did not respond". To use public DNS instead, run this in an'
  Write-Note 'ADMIN PowerShell (once per adapter):'
  foreach ($name in ($hits | Select-Object -ExpandProperty Adapter -Unique)) {
    Write-Note "  Set-DnsClientServerAddress -InterfaceAlias '$name' -ServerAddresses 1.1.1.1,8.8.8.8"
  }
}

# Task Scheduler entry that runs scheduled-start.bat (pm2 resurrect) at login.
# Unlike schtasks' defaults it still fires on battery, and waits 30s for Wi-Fi.
# Priority 4 = Normal. The default (7) is Below Normal, which pm2 and the bot
# inherit, so a running game starves them.
# Throws if it can't: a task first made from an admin window is read-only to
# the normal account, so replacing it needs admin (bot.bat option 6).
function Register-BotAutostart {
  $user = "$env:USERDOMAIN\$env:USERNAME"
  $action = New-ScheduledTaskAction -Execute (Join-Path $Root 'scheduled-start.bat') -WorkingDirectory $Root
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  $trigger.Delay = 'PT30S'
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -Priority 4
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null
}

# AC "sleep after" in seconds, or $null if powercfg's output couldn't be read.
function Get-AcSleepSeconds {
  $out = & powercfg.exe /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE 2>$null
  $line = $out | Where-Object { $_ -match 'AC Power Setting Index' } | Select-Object -First 1
  if ($line -match '0x([0-9a-fA-F]+)') { return [Convert]::ToInt64($Matches[1], 16) }
  return $null
}
