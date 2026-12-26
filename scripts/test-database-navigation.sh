#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
version=$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')
build="build/v$version/database-navigation"
output="outputs/v$version/final-regression"
mkdir -p "$build" build/macos/module-cache "$output"
# Compile the current product sources with an isolated synthetic test entry point.
# No app is launched and no user data-root or model service is used.
sources=(macOS/Sources/**/*.swift)
sources=(${sources:#macOS/Sources/App/NexoApp.swift})
{
  xcrun --sdk macosx swiftc -swift-version 5 -Onone -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache "${sources[@]}" macOS/Tests/DatabaseNavigationTests.swift -o "$build/tests"
  "$build/tests"
} 2>&1 | tee "$output/database-navigation.log"
