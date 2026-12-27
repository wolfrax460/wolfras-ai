@echo off
rem Downloads Qwen3.5-9B (about 6 GB) and its image add-on (about 1 GB). Run again to resume.
setlocal
cd /d "%~dp0"
if not exist models mkdir models
set "BASE=https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/main"
curl.exe -L --fail -C - -o models\Qwen3.5-9B-Q4_K_M.gguf %BASE%/Qwen3.5-9B-Q4_K_M.gguf || goto failed
curl.exe -L --fail -C - -o models\mmproj-F16.gguf %BASE%/mmproj-F16.gguf || echo The image add-on did not download. Text chat works without it.
echo Done. Run start-wolfras.bat
pause
exit /b 0
:failed
echo Download failed. Run this again to continue, or download the file in a browser into the models folder.
pause
exit /b 1
