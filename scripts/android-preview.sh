#!/usr/bin/env bash
# Install over the isolated Android QA app; keep its data and the release app.
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
if [[ -z "${JAVA_HOME:-}" ]]; then
  if [[ -d /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ]]; then
    export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
  else export JAVA_HOME="$(/usr/libexec/java_home -v 21)"; fi
fi
device="$(adb -e get-serialno)"
npm run build
npx cap sync android
(cd android && ./gradlew -PlocuePreview assembleDebug)
adb -s "$device" install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$device" shell am start -W -n com.jerryl20.sayable.geminitest/com.jerryl20.sayable.MainActivity
adb -s "$device" shell pidof com.jerryl20.sayable.geminitest
