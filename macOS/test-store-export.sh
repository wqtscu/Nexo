#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
NEXO_STORE_EXPORT_BUILD=build/macos/store-export-tests
mkdir -p "$NEXO_STORE_EXPORT_BUILD" build/macos/module-cache
xcrun --sdk macosx swiftc -swift-version 5 -target "$(uname -m)-apple-macos14.0" -parse-as-library \
    -module-cache-path build/macos/module-cache \
    macOS/Sources/App/StoreExport.swift macOS/Tests/StoreExportTests.swift -o "$NEXO_STORE_EXPORT_BUILD/test-store-export"
NEXO_STORE_EXPORT_ROOT=$(mktemp -d "$PWD/$NEXO_STORE_EXPORT_BUILD/run.XXXXXX")
"$NEXO_STORE_EXPORT_BUILD/test-store-export" "$NEXO_STORE_EXPORT_ROOT"
