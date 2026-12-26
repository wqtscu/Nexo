#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
build=${1:-build/ui/literature-overview}
[[ "$build" == build/* && "$build" != *..* ]] || { echo "Output must be inside build/" >&2; exit 2; }
mkdir -p "$build" "build/macos/module-cache"
run_dir=$(mktemp -d "$build/presentation.XXXXXX")
trap '/bin/rm -rf -- "$run_dir"' EXIT
cp -R macOS/Sources "$run_dir/Sources"
sed 's/^@main struct NexoApp:App/struct NexoApp:App/' macOS/Sources/App/NexoApp.swift > "$run_dir/AppLifecycle.swift"
tests=(LiteratureOverviewPresentation RealLiteratureReaderPresentation RealLiteratureScrollPresentation RealReaderSidebarReflow RealReaderTranslationWheel)
for name in "${tests[@]}"; do cp "macOS/Tests/$name.swift" "$run_dir/"; done
sources=("$run_dir"/Sources/**/*.swift);sources=(${sources:#*App/NexoApp.swift})
app="$run_dir/Nexo Presentation Tests.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/ambient"
cp shared/design-tokens.json "$app/Contents/Resources/design-tokens.json"
cp resources/brand/BrandMark.pdf "$app/Contents/Resources/BrandMark.pdf"
cp -R resources/ambient/companion "$app/Contents/Resources/ambient/"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Tests</string><key>CFBundleIdentifier</key><string>studio.voltfigure.presentation-tests</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>
PLIST
xcrun --sdk macosx swiftc -swift-version 5 -Onone -D VOLT_NATIVE_TESTS -D NEXO_RESTORATION_TESTS -target "$(uname -m)-apple-macos14.0" -parse-as-library -module-cache-path "build/macos/module-cache" "${sources[@]}" "$run_dir"/*.swift -o "$app/Contents/MacOS/Tests" -framework SwiftUI -framework AppKit -framework Charts -framework Security -framework LocalAuthentication -framework WebKit -framework PDFKit -framework AVFoundation
NEXO_PRESENTATION_OUTPUT="$PWD/$build" "$app/Contents/MacOS/Tests"
