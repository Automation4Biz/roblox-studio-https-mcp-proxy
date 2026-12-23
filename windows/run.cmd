@echo off
rem Keeps the bridge running. Started at logon by the scheduled task that install.ps1 creates.
cd /d "%~dp0.."
:loop
for %%F in (logs\bridge.log) do if %%~zF GTR 5000000 move /y logs\bridge.log logs\bridge.old.log >nul
"%ProgramFiles%\nodejs\node.exe" --env-file=bridge.env "%~dp0..\src\bridge.js" >> logs\bridge.log 2>&1
rem A 5 second pause; timeout.exe refuses to run without a console.
ping -n 6 127.0.0.1 >nul
goto loop
