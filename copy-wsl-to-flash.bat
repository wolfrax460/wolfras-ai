@echo off
rem Copies your WSL Ubuntu and Kali next to Wolfras AI on the flash disk.
setlocal
cd /d "%~dp0"
node scripts\copy-wsl.mjs %*
pause
