#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
version=$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')
build="build/v$version/structured-experiment-tests"
mkdir -p "$build" build/macos/module-cache "outputs/v$version"
xcrun --sdk macosx swiftc -swift-version 5 -Onone -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache macOS/Sources/App/{Bridge,StoreConfiguration,Localization}.swift macOS/Sources/Notebook/NotebookModel.swift macOS/Tests/StructuredExperimentTests.swift -o "$build/structured-experiment" -framework SwiftUI -framework AppKit -framework CFNetwork
"$build/structured-experiment"
