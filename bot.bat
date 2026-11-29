@echo off
setlocal
cd /d "%~dp0"
title CCN bot

REM Everyday control for the bot, in one place. Replaces start-bot.bat,
REM stop.bat, stop-permanently.bat, deploy-and-restart.bat and the old
REM health-check / fix-autostart launchers. scheduled-start.bat stays separate:
REM Task Scheduler runs that one at login.

REM Option 6 relaunches this file as admin with this argument.
if /i "%~1"=="repair-autostart" goto :repair_elevated

:menu
echo.
echo ================= CCN bot =================
echo   1  Start / restart
echo   2  Restart + register slash commands  (after adding or changing a command)
echo   3  Stop                               (comes back after a reboot)
echo   4  Stop and remove from autostart     (stays off until you pick 1)
echo   5  Health check
echo   6  Repair autostart                   (asks for admin)
echo   7  Recent logs
echo   0  Exit
echo.
choice /c 12345670 /n /m "Pick a number: "
if errorlevel 8 exit /b 0
if errorlevel 7 goto :logs
if errorlevel 6 goto :repair
if errorlevel 5 goto :health
if errorlevel 4 goto :remove
if errorlevel 3 goto :stop
if errorlevel 2 goto :deploy
goto :start

:start
call :run_bot
goto :done

:deploy
echo Registering slash commands with Discord...
call npm run deploy-commands
if errorlevel 1 (
  echo.
  echo Registering commands failed - scroll up for the error. The bot was not restarted.
  goto :done
)
call :run_bot
goto :done

:stop
call pm2 describe classified-ccn-bot >nul 2>nul
if errorlevel 1 (
  echo Bot is not known to pm2 - nothing to stop.
) else (
  echo Stopping the bot...
  call npm run pm2:stop
  call pm2 save
)
call pm2 list
goto :done

:remove
call pm2 describe classified-ccn-bot >nul 2>nul
if errorlevel 1 (
  echo Bot is not known to pm2 - nothing to stop.
) else (
  echo Stopping and removing the bot from pm2...
  call pm2 delete classified-ccn-bot
  call pm2 save --force
  echo The bot is no longer in pm2's saved list, so a reboot will NOT start it.
  echo Pick 1 to bring it back.
)
call pm2 list
goto :done

:health
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0new-laptop\lib\doctor.ps1"
goto :done

:repair
net session >nul 2>nul
if errorlevel 1 (
  echo Opening an admin window for this ^(approve the UAC prompt^)...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList 'repair-autostart' -Verb RunAs"
  goto :done
)
:repair_elevated
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0new-laptop\lib\fix-autostart.ps1"
if /i "%~1"=="repair-autostart" (
  echo.
  pause
  exit /b
)
goto :done

:logs
call pm2 logs classified-ccn-bot --lines 40 --nostream
goto :done

:done
echo.
pause
goto :menu

REM Start the bot, or restart it if pm2 already knows it, then save.
:run_bot
call pm2 describe classified-ccn-bot >nul 2>nul
if errorlevel 1 (
  echo Bot not yet running under pm2 - starting it fresh...
  call npm run pm2:start
) else (
  echo Restarting the bot...
  call npm run pm2:restart
)
call pm2 save
echo.
call pm2 list
exit /b 0
