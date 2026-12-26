#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
version="${VOLT_TEST_VERSION:-$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')}"
export VOLT_TEST_VERSION="$version"
build="build/v$version/database-workflow"
mkdir -p "$build" build/macos/module-cache "outputs/v$version/database-workflow"
sources=(macOS/Sources/**/*.swift);sources=(${sources:#*App/NexoApp.swift})
xcrun --sdk macosx swiftc -swift-version 5 -Onone -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache "${sources[@]}" macOS/Tests/DatabaseContextPresentationTests.swift -o "$build/context-presentation-tests" -framework SwiftUI -framework AppKit -framework Security -framework LocalAuthentication -framework WebKit -framework PDFKit
"$build/context-presentation-tests"
