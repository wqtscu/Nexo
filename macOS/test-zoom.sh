#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
version=$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')
mkdir -p "build/v$version" "outputs/v$version" build/macos/module-cache
sources=(macOS/Sources/**/*.swift)
sources=(${sources:#*App/NexoApp.swift})
xcrun --sdk macosx swiftc -D VOLT_NATIVE_TESTS -swift-version 5 -O -whole-module-optimization -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache "${sources[@]}" macOS/Tests/FigureZoom.swift -o "build/v$version/zoom-tests" -framework SwiftUI -framework AppKit -framework Security -framework LocalAuthentication -framework WebKit -framework PDFKit
"build/v$version/zoom-tests"
