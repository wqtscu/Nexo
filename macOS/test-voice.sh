#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
NEXO_VOICE_TEST_BUILD=build/macos/voice-tests
mkdir -p "$NEXO_VOICE_TEST_BUILD" build/macos/module-cache
xcrun --sdk macosx swiftc -swift-version 5 -target "$(uname -m)-apple-macos14.0" -parse-as-library \
    -module-cache-path build/macos/module-cache \
    macOS/Sources/App/{Bridge,StoreConfiguration}.swift macOS/Sources/Chat/VoiceCapture.swift \
    macOS/Tests/VoiceCaptureLifecycle.swift -o "$NEXO_VOICE_TEST_BUILD/voice-tests" \
    -framework AVFoundation -framework AppKit -framework CFNetwork
"$NEXO_VOICE_TEST_BUILD/voice-tests"
