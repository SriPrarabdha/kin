#!/usr/bin/env bash
# Downloads the open-source Piper voices Kin uses for server TTS (run by sherpa-onnx in Node).
# Hindi: hi_IN priyamvada (dataset licence CC BY-NC-SA 4.0, demo/non-commercial use).
# English: en_GB jenny_dioco. Both are repackaged with espeak-ng data by the sherpa-onnx project.
set -euo pipefail
DIR="${VOICES_DIR:-$(dirname "$0")/../voices}"
mkdir -p "$DIR"
BASE=https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models
TMP="$(mktemp -d "$DIR/.download.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
for v in vits-piper-hi_IN-priyamvada-medium vits-piper-en_GB-jenny_dioco-medium; do
  model="${v#vits-piper-}.onnx"
  if [ -s "$DIR/$v/$model" ] && [ -s "$DIR/$v/tokens.txt" ] && [ -d "$DIR/$v/espeak-ng-data" ]; then
    echo "have $v"; continue
  fi
  echo "downloading $v"
  curl --fail --location --show-error --retry 5 --retry-delay 3 --connect-timeout 20 \
    --max-time 1800 --output "$TMP/$v.tar.bz2" "$BASE/$v.tar.bz2"
  tar xjf "$TMP/$v.tar.bz2" -C "$TMP"
  test -s "$TMP/$v/$model"
  test -s "$TMP/$v/tokens.txt"
  test -d "$TMP/$v/espeak-ng-data"
  # A failed download never leaves a voice marked as installed.
  if [ -d "$DIR/$v" ]; then rm -rf "${DIR:?}/$v"; fi
  mv "$TMP/$v" "$DIR/$v"
done
echo "voices in $DIR"
