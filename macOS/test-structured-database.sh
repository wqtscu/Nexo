#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
version=$(work/.venv/bin/python -c 'import json;print(json.load(open("package.json"))["version"])')
mkdir -p "build/v$version/structured-qa" build/macos/module-cache "outputs/v$version/structured-workflow"
PYTHONDONTWRITEBYTECODE=1 work/.venv/bin/python -B -c 'import sys,json;sys.path.insert(0,"backend");from lab_structured import catalog;open("build/v"+json.load(open("package.json"))["version"]+"/structured-qa/catalog.json","w").write(json.dumps(catalog()))'
sources=(macOS/Sources/**/*.swift);sources=(${sources:#*App/NexoApp.swift})
xcrun --sdk macosx swiftc -swift-version 5 -Onone -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path build/macos/module-cache "${sources[@]}" macOS/Tests/StructuredDatabasePresentation.swift -o "build/v$version/structured-qa/presentation-tests" -framework SwiftUI -framework AppKit -framework Security -framework LocalAuthentication -framework WebKit -framework PDFKit
"build/v$version/structured-qa/presentation-tests"
