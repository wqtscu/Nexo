#!/bin/zsh
set -eu
cd "$(dirname "$0")/.."
qa="${NEXO_MARKET_QA:-build/market-example-presentation}"
mkdir -p "$qa" build/macos/module-cache
node scripts/build-official-agents.cjs "$qa/catalog"
scratch=$(mktemp -d "$qa/compile.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
export TMPDIR="$PWD/$scratch/" DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export NEXO_AGENT_CATALOG="$PWD/$qa/catalog" VOLTF_NATIVE_DATA="$PWD/$qa/isolated"
cp -R macOS/Sources "$scratch/"
sources=("$scratch"/Sources/**/*.swift)
sources=(${sources:#*App/NexoApp.swift})
flags=()
if [[ "${NEXO_SWIFT_ALREADY_SANDBOXED:-}" == 1 ]]; then flags+=(-disable-sandbox); fi
xcrun --sdk macosx swiftc -swift-version 5 -Onone -D VOLT_NATIVE_TESTS -whole-module-optimization -target "$(uname -m)-apple-macos14.0" \
  -parse-as-library "${flags[@]}" -module-cache-path build/macos/module-cache "${sources[@]}" \
  macOS/Tests/MarketExamplePresentation.swift -o "$scratch/presentation" \
  -framework SwiftUI -framework AppKit -framework Security -framework LocalAuthentication -framework WebKit -framework PDFKit -framework AVFoundation
"$scratch/presentation"
"$PWD/runtime/darwin-$(uname -m)/python/bin/python3" -I -B - "$qa" <<'PY'
from pathlib import Path
from sys import argv
from PIL import Image

for kind in ("cycling-report", "neware-review", "region-measurement", "cycling-comparison", "stem-columns"):
    for width in (480, 800):
        name = Path(argv[1]) / f"{kind}-{width}-expanded.png"
        with Image.open(name) as image:
            w, h = image.size
            body = image.convert("L").crop((int(w*.08), int(h*.21), int(w*.92), int(h*.58)))
            ink = sum(body.histogram()[:220])
            if ink < body.width * body.height * .006:
                raise SystemExit(f"Missing scrollable sample in {name}")
PY
