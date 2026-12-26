#!/bin/zsh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP="$SCRIPT_DIR/../build/macos/Nexo.app"
BINARY="$APP/Contents/MacOS/Nexo"
NEEDS_BUILD=0
[[ -x "$BINARY" ]] || NEEDS_BUILD=1
for SOURCE in "$SCRIPT_DIR"/Sources/**/*.swift "$SCRIPT_DIR/build.sh" \
    "$SCRIPT_DIR"/../scripts/build-official-{agents,workflows}.cjs "$SCRIPT_DIR"/../workflows/official/*.py \
    "$SCRIPT_DIR/../backend/neware_io.py" "$SCRIPT_DIR/../package.json" \
    "$SCRIPT_DIR/../resources/samples/cycling-comparison-paper.pdf" "$SCRIPT_DIR/../requirements-verified.txt" \
    "$SCRIPT_DIR/../shared/locales/ui.json" "$SCRIPT_DIR/../shared/design-tokens.json" \
    "$SCRIPT_DIR"/../resources/brand/{Nexo.icns,BrandMark.pdf} \
    "$SCRIPT_DIR"/../resources/ambient/{LICENSE.txt,SOURCE.json,companion} \
    "$SCRIPT_DIR"/../resources/ambient/companion/**/*(.N); do
  [[ "$SOURCE" -nt "$BINARY" ]] && NEEDS_BUILD=1
done
[[ -d "$APP/Contents/Resources/agent-catalog" ]] || NEEDS_BUILD=1
if [[ "$NEEDS_BUILD" == 1 ]]; then "$SCRIPT_DIR/build.sh"; fi
BUILD_DIR="$SCRIPT_DIR/../build/macos"
LAUNCH_SOURCE="$SCRIPT_DIR/../scripts/launch-macos-isolated-qa.swift"
LAUNCHER="$BUILD_DIR/launch-verified"
if [[ ! -x "$LAUNCHER" || "$LAUNCH_SOURCE" -nt "$LAUNCHER" ]]; then
    mkdir -p "$BUILD_DIR/swift-tmp" "$BUILD_DIR/module-cache"
    stage=$(mktemp -d "$BUILD_DIR/swift-tmp/launcher.XXXXXX")
    trap 'rm -rf "$stage"' EXIT
    if [[ -d /Applications/Xcode.app/Contents/Developer ]]; then export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer; fi
    TMPDIR="$BUILD_DIR/swift-tmp/" /usr/bin/xcrun --sdk macosx swiftc -swift-version 5 -target "$(uname -m)-apple-macos14.0" -Osize \
        -module-cache-path "$BUILD_DIR/module-cache" "$LAUNCH_SOURCE" -o "$stage/launch-verified"
    mv -f "$stage/launch-verified" "$LAUNCHER"
    rmdir "$stage"
    trap - EXIT
fi
exec "$LAUNCHER" --workbench "$APP"
