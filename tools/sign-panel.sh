#!/bin/bash
# Run from WSL after changing anything in panel/. Photoshop only loads panels that are signed.
# Uses .signing/ZXPSignCmd.exe (https://github.com/Adobe-CEP/CEP-Resources/tree/master/ZXPSignCMD).
# The self-made certificate is created on first use. .signing/ must stay out of git.
set -e
cd "$(dirname "$0")/.."
S=.signing; umask 077; mkdir -p $S build
[ -f $S/password ] || head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' > $S/password
T=$(wslpath "$(cd /mnt/c && cmd.exe /c 'echo %TEMP%' | tr -d '\r')")/psd-recorder-sign-$$
mkdir -p "$T"; trap 'rm -rf "$T"' EXIT
cp $S/ZXPSignCmd.exe "$T"; cp -r panel "$T/panel"; P=$(cat $S/password)
[ -f $S/cert.p12 ] && cp $S/cert.p12 "$T"
cd "$T"
[ -f cert.p12 ] || ./ZXPSignCmd.exe -selfSignedCert US NA "PSD Recorder" "PSD Recorder" "$P" cert.p12 -validityDays 9000
./ZXPSignCmd.exe -sign panel panel.zxp cert.p12 "$P"
./ZXPSignCmd.exe -verify panel.zxp -certinfo
cd - > /dev/null
[ -f $S/cert.p12 ] || cp "$T/cert.p12" $S/
cp "$T/panel.zxp" build/; chmod 644 build/panel.zxp
