@echo off
rem Run once on a PC with Node.js 22+ and internet. After that the folder runs from a flash disk.
setlocal
cd /d "%~dp0"
set "QUIET=%~1"
where node >nul 2>nul || (echo Install Node.js 22 or newer first: https://nodejs.org & pause & exit /b 1)
call npm run setup || goto failed
rem A disk or antivirus hiccup can leave files unpacked halfway. Reinstall once if so.
if not exist server\node_modules\.bin\tsc.cmd (
  echo Some files did not unpack. Installing the server again...
  if exist server\node_modules rmdir /s /q server\node_modules
  call npm ci --prefix server || goto failed
)
if not exist server\node_modules\.bin\tsc.cmd (echo The server install is still incomplete. & goto failed)
call npm run build || goto failed
if not exist runtime mkdir runtime
for /f "delims=" %%N in ('node -p "process.execPath"') do copy /y "%%N" runtime\node.exe >nul
rem llama.cpp needs these Microsoft files; a clean PC or Windows Sandbox may not have them.
for %%F in (msvcp140.dll vcruntime140.dll vcruntime140_1.dll) do (
  if exist "%SystemRoot%\System32\%%F" for /d %%L in (llama-*) do copy /y "%SystemRoot%\System32\%%F" "%%L\" >nul
)
if not exist models mkdir models
echo.
if defined QUIET exit /b 0
echo Done. Put your .gguf model in the "models" folder, then run start-wolfras.bat
pause
exit /b 0
:failed
echo Something failed. Read the messages above.
pause
exit /b 1
