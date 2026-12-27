@echo off
rem The engine (llama.cpp) from the command line:  wolfras <tool> [options]
setlocal
set "ENGINE=%~dp0engine"
if not exist "%ENGINE%\llama-server.exe" for /d %%L in ("%~dp0llama-*") do set "ENGINE=%%~fL"
if "%~1"=="" goto help
if /i "%~1"=="help" goto help
if /i "%~1"=="start" (call "%~dp0start-wolfras.bat" & exit /b)
set "TOOL=%~1"
if /i "%TOOL%"=="chat" set "TOOL=cli"
if /i "%TOOL%"=="serve" set "TOOL=server"
if /i "%TOOL%"=="vision" set "TOOL=mtmd-cli"
if /i "%TOOL%"=="split" set "TOOL=gguf-split"
if not exist "%ENGINE%\llama-%TOOL%.exe" (echo Wolfras has no tool called "%~1". & goto help)
set "ARGS="
:collect
shift
if "%~1"=="" goto run
set ARGS=%ARGS% %1
goto collect
:run
"%ENGINE%\llama-%TOOL%.exe" %ARGS%
exit /b %errorlevel%
:help
echo Usage: wolfras ^<tool^> [options]        (add --help to see a tool's options)
echo   start      the Wolfras AI app
echo   chat       talk to a model in this window:  wolfras chat -m models\file.gguf
echo   serve      the engine's own server
echo   vision     ask about images
echo   tts        text to speech (needs speech models)
echo   bench, quantize, tokenize, split, perplexity, imatrix, fit-params
exit /b 0
