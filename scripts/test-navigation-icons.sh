#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
version=${VOLT_ICON_TEST_VERSION:-$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')}
export VOLT_ICON_TEST_VERSION="$version"
mkdir -p "build/v$version/navigation-icons" build/macos/module-cache "outputs/v$version/navigation-icons"
# Freeze only the production glyph/style sources, independent of parallel feature edits.
source_dir="build/v$version/navigation-icons/test-sources"
mkdir -p "$source_dir"
cp macOS/Sources/Research/ResearchNavigationIcon.swift macOS/Sources/App/Design.swift macOS/Tests/ResearchNavigationIcons.swift "$source_dir/"
xcrun --sdk macosx swiftc -D NAVIGATION_ICON_ISOLATED_TEST -swift-version 5 -Onone -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache "$source_dir/"*.swift -o "build/v$version/navigation-icons/icon-tests" -framework SwiftUI -framework AppKit
"build/v$version/navigation-icons/icon-tests"
