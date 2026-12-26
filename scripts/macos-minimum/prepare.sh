#!/bin/bash
# Build the small portable verifier. The receiving Mac needs only its built-in utilities.
set -eu
test "$#" = 1 || { echo 'Usage: prepare.sh NEW_KIT_DIRECTORY' >&2; exit 2; }
kit=$1
mkdir "$kit"
kit=$(cd "$kit" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
src="$here/../../macOS/Sources/App"
work=$(mktemp -d "$kit/.compile.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
export TMPDIR="$work"
xcrun swiftc -swift-version 5 -target arm64-apple-macos14.0 -D NEXO_STORE -parse-as-library \
    -module-cache-path "$work/modules" "$here/RuntimeCheck.swift" "$src/Bridge.swift" "$src/StoreConfiguration.swift" \
    "$src/StoreSelectedInputs.swift" "$src/StoreProjectFiles.swift" -o "$kit/RuntimeCheck"
cp "$here/verify.sh" "$kit/verify.sh"
