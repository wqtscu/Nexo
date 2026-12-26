#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
build=build/store/selected-input-tests
mkdir -p "$build" build/macos/module-cache
fixture=$(mktemp -d "$build/fixture.XXXXXX")
trap 'rm -rf "$fixture"' EXIT
xcrun --sdk macosx swiftc -parse-as-library -swift-version 5 -module-cache-path build/macos/module-cache \
    macOS/Sources/App/StoreProjectFiles.swift macOS/Sources/App/StoreSelectedInputs.swift \
    macOS/Sources/Research/DatabaseImportRequest.swift macOS/Sources/App/Localization.swift macOS/Sources/Research/DatabaseImportPlan.swift \
    macOS/Tests/StoreSelectedInputsTests.swift -o "$build/verify"
"$build/verify" "$fixture"
