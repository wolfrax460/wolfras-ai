@echo off
rem Adds Ubuntu and Kali Linux to WSL on this computer, on the drive you choose.
setlocal
cd /d "%~dp0"
echo Ubuntu and Kali are installed on this computer, not on a flash disk.
set "BASE=%~d0\WSL"
set /p "BASE=Folder for them (Enter for %~d0\WSL): "
set "BASE=%BASE:"=%"
for %%D in (Ubuntu kali-linux) do call :add %%D
echo.
echo Open each one once from the Start menu to make its user name and password.
pause
exit /b 0
:add
choice /c YN /m "Install %1"
if errorlevel 2 exit /b 0
wsl --install -d %1 --location "%BASE%\%1" --no-launch
if errorlevel 1 echo %1 was not installed. If WSL is old, run "wsl --update" and try again.
exit /b 0
