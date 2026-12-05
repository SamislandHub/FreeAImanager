@echo off
chcp 65001 >nul
cd /d "%~dp0"

rem Electron runtime lives on C: because this machine cannot execute
rem newly written exe files on the F: drive. Delete the next line to use
rem the bundled runtime in node_modules on a normal machine.
set "ELECTRON_OVERRIDE_DIST_PATH=%LOCALAPPDATA%\FreeAI-Manager\runtime"

start "" node "node_modules\electron\cli.js" .
