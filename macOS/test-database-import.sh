#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
# Foundation-only checks: no app launch, NSApplication, user-data reads or
# Desktop test artifacts. Caller may choose a different unprotected temp root.
build="${VOLT_IMPORT_TEST_DIR:-${TMPDIR:-/tmp}/research-assistant-import-tests}"
mkdir -p "$build/module-cache"
xcrun --sdk macosx swiftc -swift-version 5 -Onone -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path "$build/module-cache" macOS/Sources/App/Localization.swift macOS/Sources/Research/DatabaseImportPlan.swift macOS/Tests/DatabaseImportPlanTests.swift -o "$build/database-import-tests"
"$build/database-import-tests"
