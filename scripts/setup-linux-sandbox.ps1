# Builds a small Linux (Alpine) inside this folder, using WSL. It cannot see your Windows drives.
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root 'wsl'
$name = 'wolfras-' + $root.Substring(0, 1).ToLower()

wsl.exe --status | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'WSL is not ready. Run "wsl --install --no-distribution" as administrator, restart, then run this again.' }
if (Test-Path (Join-Path $dir 'ext4.vhdx')) { Write-Host 'The Linux sandbox already exists. Delete the wsl folder to rebuild it.'; return }

$base = 'https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64'
$list = (Invoke-WebRequest -UseBasicParsing "$base/latest-releases.yaml").Content
if ($list -is [byte[]]) { $list = [Text.Encoding]::UTF8.GetString($list) }
$file = [regex]::Match($list, 'alpine-minirootfs-[\d.]+-x86_64\.tar\.gz').Value
if (-not $file) { throw 'Could not find the Alpine download.' }
$tar = Join-Path $env:TEMP $file
Invoke-WebRequest -UseBasicParsing "$base/$file" -OutFile $tar
$published = (Invoke-WebRequest -UseBasicParsing "$base/$file.sha256").Content
if ($published -is [byte[]]) { $published = [Text.Encoding]::UTF8.GetString($published) }
if ((Get-FileHash $tar -Algorithm SHA256).Hash -ne ($published -split '\s+')[0]) { throw 'The download is damaged (checksum mismatch).' }

wsl.exe --import $name $dir $tar --version 2
if ($LASTEXITCODE -ne 0) { throw 'Import failed. The flash disk should be formatted NTFS.' }

$setup = @'
set -e
apk add --no-cache bash coreutils curl git jq python3 py3-pip nodejs npm build-base ripgrep zip unzip openssh-client
adduser -D -u 1000 wolf
mkdir -p /workspace
printf '[automount]\nenabled=false\nmountFsTab=false\n[interop]\nenabled=false\nappendWindowsPath=false\n[user]\ndefault=wolf\n' > /etc/wsl.conf
'@
$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($setup.Replace("`r", '')))
wsl.exe -d $name -u root --exec sh -c "echo $encoded | base64 -d | sh"
if ($LASTEXITCODE -ne 0) { wsl.exe --unregister $name; throw 'Setup inside Linux failed.' }
wsl.exe --terminate $name
Write-Host 'Linux sandbox ready.'
