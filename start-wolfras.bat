@echo off
setlocal
cd /d "%~dp0"
set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"
if not exist server\dist\index.js (echo Run make-portable.bat first. & pause & exit /b 1)

rem Find llama-server and a model. The drive letter of a flash disk can change.
set "LLAMA="
for /d %%L in (llama-*) do if exist "%%L\llama-server.exe" set "LLAMA=%%L\llama-server.exe"
set "MODEL="
set "MMPROJ="
for %%D in ("%~dp0models" "%~d0\PortableAI\models" "C:\PortableAI\models" "D:\PortableAI\models" "E:\PortableAI\models" "F:\PortableAI\models") do (
  if not defined MODEL if exist "%%~D\*.gguf" (
    for %%M in ("%%~D\*.gguf") do (
      echo %%~nxM | findstr /i "mmproj" >nul && (set "MMPROJ=%%~fM") || (if not defined MODEL set "MODEL=%%~fM")
    )
  )
)
set "VISION="
if defined MMPROJ set VISION=--mmproj "%MMPROJ%"

if defined LLAMA if defined MODEL (
  echo Model: "%MODEL%"
  start "llama-server" /min "%LLAMA%" -m "%MODEL%" %VISION% -c 16384 --host 127.0.0.1 --port 8080
) else (
  echo No llama-server or model found: only external APIs will work.
)

if not exist data\keys.json (
  echo.
  echo FIRST START: copy this admin key into Settings, General, API Key.
  "%NODE%" --env-file-if-exists=.env server\dist\cli.js create admin --admin
  echo.
  pause
)

rem The app's own browser profile keeps your chats in this folder, not on the PC.
start "" /b cmd /c "ping -n 4 127.0.0.1 >nul & start msedge --user-data-dir="%~dp0data\app-profile" --no-first-run --app=http://127.0.0.1:3000"
echo Wolfras AI is running. Close this window to stop it.
"%NODE%" --env-file-if-exists=.env server\dist\index.js
pause
