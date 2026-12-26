#!/bin/zsh
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
# Only a CLI test. No app launch/signing, Desktop access prompt or user data.
build="$(mktemp -d "${TMPDIR:-/tmp/}research-completeness.XXXXXX")"
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
xcrun --sdk macosx swiftc -swift-version 5 -Onone -parse-as-library -module-cache-path "$build/module-cache" "$root/macOS/Sources/Research/StructuredCompleteness.swift" "$root/macOS/Tests/StructuredCompletenessTests.swift" -o "$build/completeness"
"$build/completeness"
printf 'Test artifacts: %s\n' "$build"
