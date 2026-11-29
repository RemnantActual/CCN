@echo off
REM Run on the NEW machine, from inside the copied project folder. Safe to re-run.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0lib\setup.ps1" %*
set "RC=%ERRORLEVEL%"
echo.
pause
exit /b %RC%
