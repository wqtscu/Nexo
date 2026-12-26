#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
version=$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')
mkdir -p "build/v$version" "outputs/v$version"
mkdir -p build/macos/swift-tmp build/macos/module-cache
test_dir=$(mktemp -d build/macos/swift-tmp/chat-tests.XXXXXX)
trap 'rm -rf "$test_dir"' EXIT
export TMPDIR="$PWD/$test_dir/" VOLTF_NATIVE_DATA="$PWD/$test_dir/data"
cp -R macOS/Sources "$test_dir/"
sources=("$test_dir"/Sources/**/*.swift)
sources=(${sources:#*App/NexoApp.swift})
flags=()
if [[ "${NEXO_SWIFT_ALREADY_SANDBOXED:-}" == 1 ]]; then flags+=(-disable-sandbox); fi
xcrun --sdk macosx swiftc -swift-version 5 -Onone -whole-module-optimization "${flags[@]}" -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache "${sources[@]}" macOS/Tests/ChatPresentation.swift -o "$test_dir/chat-presentation-tests" -framework SwiftUI -framework AppKit -framework Security -framework LocalAuthentication -framework WebKit -framework PDFKit -framework AVFoundation
"$test_dir/chat-presentation-tests"
