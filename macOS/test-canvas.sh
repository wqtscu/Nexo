#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
version=$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')
mkdir -p "build/v$version" "outputs/v$version" build/macos/module-cache
sources=(macOS/Sources/**/*.swift)
sources=(${sources:#*App/NexoApp.swift})
xcrun --sdk macosx swiftc -swift-version 5 -O -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache "${sources[@]}" macOS/Tests/CanvasInteraction.swift -o "build/v$version/canvas-tests" -framework SwiftUI -framework AppKit -framework Security -framework LocalAuthentication
"build/v$version/canvas-tests"
