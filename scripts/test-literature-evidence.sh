#!/bin/zsh
# Pure synthetic source-location checks. No app launch, real data, or model calls.
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
version="${VOLT_TEST_VERSION:-$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')}"
build="build/v$version/evidence-toolbar-tests"
output="outputs/v$version/database-workflow"
mkdir -p "$build" build/macos/module-cache "$output"
sources=(macOS/Sources/**/*.swift);sources=(${sources:#*App/NexoApp.swift})
{
  xcrun --sdk macosx swiftc -swift-version 5 -Onone -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache "${sources[@]}" macOS/Tests/LiteratureEvidencePresentationTests.swift -o "$build/tests" -framework SwiftUI -framework AppKit -framework Security -framework LocalAuthentication -framework WebKit -framework PDFKit
  "$build/tests"
} 2>&1 | tee "$output/evidence-toolbar-tests.log"
