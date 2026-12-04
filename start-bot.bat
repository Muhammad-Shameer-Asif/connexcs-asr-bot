@echo off
title ConnexCS ASR WhatsApp Bot
cd /d "%~dp0"

:loop
echo [%date% %time%] Starting ConnexCS ASR Bot...
node src/index.js
echo [%date% %time%] Bot stopped (exit code %errorlevel%). Restarting in 10 seconds...
timeout /t 10 /nobreak >nul
goto loop
