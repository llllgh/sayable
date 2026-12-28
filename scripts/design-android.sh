#!/usr/bin/env bash
# Debug-only application ID. No signing credentials, API keys or private articles.
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
if [[ -z "${JAVA_HOME:-}" ]]; then
  if [[ -d /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ]]; then
    export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
  else export JAVA_HOME="$(/usr/libexec/java_home -v 21)"; fi
fi
adb -e get-state
npm run build
npx --no-install cap sync android
(cd android && ./gradlew -PlocueDesignQA assembleDebug)
adb -e install -r android/app/build/outputs/apk/debug/app-debug.apk
node scripts/design-capture.mjs --android "$@"
