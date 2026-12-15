#!/usr/bin/env bash
set -euo pipefail

TEST_APK="${1:-}"
if [ -z "$TEST_APK" ]; then
  echo "::error::No release APK path provided to emulator smoke script." >&2
  exit 1
fi
if [ ! -f "$TEST_APK" ]; then
  echo "::error::Release APK not found at $TEST_APK." >&2
  exit 1
fi

adb install -r "$TEST_APK"
curl -fsSL "https://github.com/mobile-dev-inc/maestro/releases/download/cli-1.39.13/maestro.zip" -o /tmp/maestro.zip
unzip -q /tmp/maestro.zip -d "$HOME/.maestro"
export PATH="$PATH:$HOME/.maestro/maestro/bin"
maestro test apps/player-android/.maestro/smoke-transfer.yaml
