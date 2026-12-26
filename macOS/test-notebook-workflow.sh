#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
version=$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')
build="build/v$version/notebook-workflow-tests"
mkdir -p "$build" build/macos/module-cache "outputs/v$version"
xcrun --sdk macosx swiftc -swift-version 5 -Onone -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache macOS/Sources/Notebook/NotebookWorkflow.swift macOS/Tests/NotebookWorkflowTests.swift -o "$build/notebook-workflow"
"$build/notebook-workflow"
