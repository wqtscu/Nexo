#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
mkdir -p build/chat-image-drops build/macos/module-cache build/macos/swift-tmp
export TMPDIR="$PWD/build/macos/swift-tmp"
flags=()
if [[ "${NEXO_SWIFT_ALREADY_SANDBOXED:-}" == 1 ]]; then flags+=(-disable-sandbox); fi
xcrun --sdk macosx swiftc "${flags[@]}" -swift-version 5 -Onone -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache macOS/Sources/App/Design.swift macOS/Sources/App/NativeControls.swift macOS/Sources/Chat/ImageClipboard.swift macOS/Tests/ChatImageDrop.swift -o build/chat-image-drops/tests -framework SwiftUI -framework AppKit
build/chat-image-drops/tests
