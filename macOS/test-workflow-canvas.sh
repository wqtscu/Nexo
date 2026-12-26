#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
qa_dir="$PWD/build/workflow-canvas-qa"
mkdir -p "$qa_dir" build/macos/module-cache
scratch="$(mktemp -d "$qa_dir/compile.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
export TMPDIR="$scratch/"
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
sources=(macOS/Sources/**/*.swift)
sources=(${sources:#*App/NexoApp.swift})
flags=()
if [[ "${NEXO_SWIFT_ALREADY_SANDBOXED:-}" == 1 ]]; then flags+=(-disable-sandbox); fi
xcrun --sdk macosx swiftc -swift-version 5 -Onone -whole-module-optimization -target "$(uname -m)-apple-macos14.0" \
    -parse-as-library "${flags[@]}" -module-cache-path build/macos/module-cache "${sources[@]}" \
    macOS/Tests/WorkflowCanvasPresentation.swift -o "$scratch/workflow-canvas-presentation" \
    -framework SwiftUI -framework AppKit -framework Security -framework LocalAuthentication \
    -framework WebKit -framework PDFKit -framework AVFoundation
"$scratch/workflow-canvas-presentation"
