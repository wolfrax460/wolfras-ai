@echo off
rem Builds the desktop app and puts it on a flash disk.
setlocal
cd /d "%~dp0"
rem Downloads and temporary files stay on this drive, not on C:.
if not exist data\temp mkdir data\temp
set "TEMP=%~dp0data\temp"
set "TMP=%~dp0data\temp"
set "npm_config_cache=%~dp0data\npm-cache"
set "electron_config_cache=%~dp0data\electron-cache"
rem Always rebuild, so an update is never copied as the old version.
call make-portable.bat quiet || exit /b 1
node scripts\install.mjs flash
set "CODE=%ERRORLEVEL%"
if not "%CODE%"=="0" (
  echo.
  echo FAILED: node scripts\install.mjs flash, exit code %CODE%. The app was NOT installed.
  echo The messages above say why. If there are none, Node.js crashed: send this text and the output of "node -v".
)
pause
