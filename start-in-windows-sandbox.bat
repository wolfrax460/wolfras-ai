@echo off
rem Runs Wolfras AI inside Windows Sandbox (Windows Pro, Enterprise or Education).
rem The sandbox has internet. It can change only this folder; nothing else on your PC.
setlocal
set "HERE=%~dp0"
set "HERE=%HERE:~0,-1%"
if not exist "%SystemRoot%\System32\WindowsSandbox.exe" (
  echo Windows Sandbox is not turned on. Search "Turn Windows features on or off",
  echo tick "Windows Sandbox" and restart. Windows Home does not have it.
  pause & exit /b 1
)
if not exist "%HERE%\runtime\node.exe" (echo Run make-portable.bat first. & pause & exit /b 1)
set "WSB=%TEMP%\wolfras.wsb"
> "%WSB%" echo ^<Configuration^>
>>"%WSB%" echo ^<Networking^>Enable^</Networking^>
>>"%WSB%" echo ^<ClipboardRedirection^>Enable^</ClipboardRedirection^>
>>"%WSB%" echo ^<MemoryInMB^>9000^</MemoryInMB^>
>>"%WSB%" echo ^<MappedFolders^>
>>"%WSB%" echo ^<MappedFolder^>^<HostFolder^>%HERE%^</HostFolder^>^<SandboxFolder^>C:\wolfras-ai^</SandboxFolder^>^<ReadOnly^>false^</ReadOnly^>^</MappedFolder^>
for %%D in ("%~d0\PortableAI\models" "D:\PortableAI\models" "E:\PortableAI\models" "F:\PortableAI\models") do (
  if exist "%%~D\*.gguf" if not defined MAPPED (
    >>"%WSB%" echo ^<MappedFolder^>^<HostFolder^>%%~D^</HostFolder^>^<SandboxFolder^>C:\PortableAI\models^</SandboxFolder^>^<ReadOnly^>true^</ReadOnly^>^</MappedFolder^>
    set MAPPED=1
  )
)
>>"%WSB%" echo ^</MappedFolders^>
>>"%WSB%" echo ^<LogonCommand^>^<Command^>cmd /c start C:\wolfras-ai\start-wolfras.bat^</Command^>^</LogonCommand^>
>>"%WSB%" echo ^</Configuration^>
start "" "%WSB%"
