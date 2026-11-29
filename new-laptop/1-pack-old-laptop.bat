@echo off
REM Run on the OLD machine: stops the bot and copies the project to a USB stick/folder.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0lib\pack.ps1" %*
set "RC=%ERRORLEVEL%"
echo.
pause
exit /b %RC%
