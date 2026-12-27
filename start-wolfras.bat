@echo off
setlocal
cd /d "%~dp0"
set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"
if not exist server\dist\index.js (echo Run make-portable.bat first. & pause & exit /b 1)

rem Keep caches and temporary files on this disk, not on the computer.
if not exist data\temp mkdir data\temp
set "TEMP=%~dp0data\temp"
set "TMP=%~dp0data\temp"
set "LLAMA_CACHE=%~dp0data\llama-cache"

set "LLAMA="
if exist engine\llama-server.exe set "LLAMA=%~dp0engine\llama-server.exe"
if not defined LLAMA for /d %%L in (llama-*) do if exist "%%L\llama-server.exe" set "LLAMA=%~dp0%%L\llama-server.exe"

rem Every .gguf in the models folder can be picked in the app.
set "MODELS=%~dp0models"
dir /s /b "%MODELS%\*.gguf" >nul 2>nul || set "MODELS=%~d0\PortableAI\models"

rem Size the context to this computer's memory.
set "RAM=8"
for /f %%R in ('powershell -NoProfile -Command "[math]::Ceiling((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory/1GB)"') do set "RAM=%%R"
set "CTX=8192"
set "LOAD=auto"
if %RAM% geq 11 (set "CTX=16384" & set "LOAD=none")
if %RAM% geq 15 set "CTX=32768"

dir /s /b "%MODELS%\*.gguf" >nul 2>nul
if errorlevel 1 (
  echo No .gguf models found: only external APIs will work.
) else if defined LLAMA (
  echo This computer has %RAM% GB of memory. Context: %CTX%.
  start "" /b "%LLAMA%" --models-dir "%MODELS%" --models-max 1 -c %CTX% --load-mode %LOAD% --host 127.0.0.1 --port 8080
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
