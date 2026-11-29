@echo off
setlocal
cd /d "%~dp0"

REM Don't run this by hand - Task Scheduler runs it at login (the
REM CCN-Bot-Resurrect task). To start or restart the bot yourself, use bot.bat.

REM Task Scheduler entries sometimes run with a stripped-down PATH, so don't
REM assume node/pm2 are already on it - locate them without hardcoding a
REM drive letter, username, or install path (this runs under whatever
REM Windows account the task is configured for, on whatever machine).

if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "PATH=%ProgramFiles(x86)%\nodejs;%PATH%"

set "PM2_CMD=%AppData%\npm\pm2.cmd"
if not exist "%PM2_CMD%" (
  for /f "delims=" %%p in ('where pm2.cmd 2^>nul') do set "PM2_CMD=%%p"
)

if not exist "%PM2_CMD%" (
  echo Could not find pm2.cmd anywhere ^(checked %%AppData%%\npm and PATH^).
  echo Run new-laptop\2-setup-new-laptop.bat first on this machine.
  exit /b 1
)

call "%PM2_CMD%" resurrect
