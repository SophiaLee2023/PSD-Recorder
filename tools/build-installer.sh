#!/bin/bash
# Run from WSL. Builds "setup.exe" from plugin/, panel/, encoder/ and installer/, using the
# C# compiler that is part of Windows. Signs the panel first if it changed.
set -e
cd "$(dirname "$0")/.."
python3 tools/check-panel.py 2> /dev/null || tools/sign-panel.sh
T=$(wslpath "$(cd /mnt/c && cmd.exe /c 'echo %TEMP%' | tr -d '\r')")/psd-recorder-build-$$
mkdir -p "$T"; trap 'rm -rf "$T"' EXIT; ROOT=$PWD
cp -r plugin encoder/Encoder.cs installer/. build/panel.zxp "$T"
cd "$T"
csc() { /mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe /nologo /optimize /platform:x64 "$@"; }
csc /unsafe /r:System.Drawing.dll '/out:plugin\Encoder.exe' Encoder.cs
resources=(/resource:panel.zxp,panel.zxp /resource:setup.ico,setup.ico)
while read -r f; do resources+=("/resource:${f//\//\\},$f"); done < <(find plugin -type f)
csc /target:winexe /win32icon:setup.ico /win32manifest:Setup.manifest /r:System.IO.Compression.dll \
    /r:System.IO.Compression.FileSystem.dll "${resources[@]}" /out:Setup.exe Setup.cs
cp Setup.exe "$ROOT/setup.exe"
echo "Built setup.exe"
