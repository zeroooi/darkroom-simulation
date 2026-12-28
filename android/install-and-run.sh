#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
ADB_BIN="${ADB:-adb}"

cd "$PROJECT_DIR"
./gradlew assembleDebug
"$ADB_BIN" reverse tcp:8765 tcp:8765
"$ADB_BIN" install -r app/build/outputs/apk/debug/app-debug.apk
"$ADB_BIN" shell am force-stop com.darkroomsimulation.display
"$ADB_BIN" shell monkey -p com.darkroomsimulation.display 1
