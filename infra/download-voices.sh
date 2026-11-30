#!/usr/bin/env bash
# Downloads the open-source Piper voices Kin uses for server TTS (run by sherpa-onnx in Node).
# Hindi: hi_IN priyamvada (dataset licence CC BY-NC-SA 4.0, demo/non-commercial use).
# English: en_GB jenny_dioco. Both are repackaged with espeak-ng data by the sherpa-onnx project.
set -euo pipefail
DIR="${VOICES_DIR:-$(dirname "$0")/../voices}"
mkdir -p "$DIR"
BASE=https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models
for v in vits-piper-hi_IN-priyamvada-medium vits-piper-en_GB-jenny_dioco-medium; do
  if [ -f "$DIR/$v/tokens.txt" ]; then echo "have $v"; continue; fi
  echo "downloading $v"
  curl -fsSL "$BASE/$v.tar.bz2" | tar xj -C "$DIR"
done
echo "voices in $DIR"
