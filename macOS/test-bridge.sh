#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
VOLT_TEST_VERSION=$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')
VOLT_TEST_BUILD="build/v$VOLT_TEST_VERSION/startup-tests"
mkdir -p "$VOLT_TEST_BUILD" build/macos/module-cache "outputs/v$VOLT_TEST_VERSION"
xcrun --sdk macosx swiftc -swift-version 5 -O -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache macOS/Sources/App/{Bridge,StoreConfiguration}.swift macOS/Tests/CoreBridgeLifecycle.swift -o "$VOLT_TEST_BUILD/bridge-lifecycle" -framework AppKit -framework CFNetwork
"$VOLT_TEST_BUILD/bridge-lifecycle"
