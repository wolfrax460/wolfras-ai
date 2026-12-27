@echo off
rem Puts a complete, self-contained Wolfras AI on a flash disk: X:\WolfrasAI
setlocal
cd /d "%~dp0"
if not exist server\dist\index.js call make-portable.bat
if not exist runtime\node.exe call make-portable.bat
if not exist runtime\node.exe (echo The build did not finish. & pause & exit /b 1)

set /p "LETTER=Flash disk drive letter (for example E): "
set "LETTER=%LETTER:~0,1%"
if not exist %LETTER%:\ (echo There is no drive %LETTER%: & pause & exit /b 1)
for /f "delims=" %%F in ('powershell -NoProfile -Command "(Get-Volume -DriveLetter %LETTER%).FileSystem"') do set "FS=%%F"
if /i "%FS%"=="FAT32" (
  echo This disk is FAT32, which cannot hold files over 4 GB, so large models will not fit.
  echo Back up the disk, format it as NTFS, then run this again.
  pause & exit /b 1
)
set "DEST=%LETTER%:\WolfrasAI"

echo Copying the app to %DEST% ...
robocopy runtime "%DEST%\runtime" /e /njh /njs /nfl /ndl >nul
robocopy server\dist "%DEST%\server\dist" /mir /njh /njs /nfl /ndl >nul
robocopy server\node_modules "%DEST%\server\node_modules" /mir /njh /njs /nfl /ndl >nul
robocopy server "%DEST%\server" package.json package-lock.json /njh /njs /nfl /ndl >nul
call npm prune --omit=dev --prefix "%DEST%\server" >nul
robocopy web\dist "%DEST%\web\dist" /mir /njh /njs /nfl /ndl >nul
for /d %%L in (llama-*) do robocopy "%%L" "%DEST%\engine" /e /njh /njs /nfl /ndl >nul
robocopy scripts "%DEST%\scripts" /e /njh /njs /nfl /ndl >nul
for %%F in (start-wolfras.bat start-in-windows-sandbox.bat setup-linux-sandbox.bat wolfras.bat README.md LICENSE .env.example) do copy /y "%%F" "%DEST%\" >nul
if not exist "%DEST%\engine\llama-server.exe" (echo The llama.cpp folder was not found next to this script. & pause & exit /b 1)
if not exist "%DEST%\models" mkdir "%DEST%\models"

set "FROM="
set /p "FROM=Folder that has your .gguf models (Enter to skip): "
if not defined FROM goto nomodels
set "FROM=%FROM:"=%"
if "%FROM:~-1%"=="\" set "FROM=%FROM:~0,-1%"
robocopy "%FROM%" "%DEST%\models" *.gguf /s /njh /njs
:nomodels

if not exist "%DEST%\.env" (
  echo.
  echo Let the AI run PowerShell on whatever computer you plug into?
  echo It has no sandbox there. You approve each command before it runs.
  choice /c YN /m "Allow"
  if errorlevel 2 (>"%DEST%\.env" echo ALLOW_HOST_SHELL=false) else (>"%DEST%\.env" echo ALLOW_HOST_SHELL=true)
)

>"%LETTER%:\Start Wolfras AI.bat" echo @call "%%~dp0WolfrasAI\start-wolfras.bat"
echo.
echo Done. On any Windows computer, open "Start Wolfras AI" on the flash disk.
echo For the Linux sandbox, run %DEST%\setup-linux-sandbox.bat once.
pause
