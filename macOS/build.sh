#!/bin/zsh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [[ "${1:-}" == "--workflow-candidate" ]]; then
    exec "$SCRIPT_DIR/build-workflows.sh" "$@"
fi
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
VOLT_RELEASE_PYTHON="$PROJECT_DIR/work/.venv/bin/python"
[[ -x "$VOLT_RELEASE_PYTHON" ]] || VOLT_RELEASE_PYTHON=/usr/bin/python3
VOLT_VERSION="$("$VOLT_RELEASE_PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$PROJECT_DIR/package.json")"
[[ "$VOLT_VERSION" =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || { echo "Invalid package version" >&2; exit 1; }
BUILD_DIR="$PROJECT_DIR/build/macos"
BUNDLE_ID=studio.voltfigure.native
DISPLAY_NAME='Nexo（内索）'
APP_NAME=Nexo
LOCAL_STAGE=
LOCAL_DATA_ROOT=
typeset -a NEXO_BUILD_FLAGS
NEXO_BUILD_FLAGS=(-O -whole-module-optimization -Xlinker -x)
if [[ "${1:-}" == "--store-shell" ]]; then
    [[ $# -le 2 && "${2:-/}" == /* ]] || { echo "Use an absolute store build directory." >&2; exit 2; }
    BUILD_DIR="${2:-$PROJECT_DIR/build/store/native}"
    NEXO_BUILD_FLAGS+=(-D NEXO_STORE)
elif [[ "${1:-}" == "--local-install-stage" && $# == 3 ]]; then
    LOCAL_STAGE="$2"
    LOCAL_DATA_ROOT="$3"
    # Fast local UI verification keeps the production identity and normal workspace.
    if [[ "${NEXO_LOCAL_DEBUG:-}" == 1 ]]; then
        NEXO_BUILD_FLAGS=(-Onone -whole-module-optimization -Xlinker -x)
    fi
    if [[ -n "${NEXO_LOCAL_BUILD_NUMBER:-}" && ! "$NEXO_LOCAL_BUILD_NUMBER" =~ '^[1-9][0-9]*$' ]]; then
        echo "Use a positive integer for the local build number." >&2; exit 2
    fi
    [[ "$LOCAL_STAGE" == /* && -d "$LOCAL_STAGE" && ! -L "$LOCAL_STAGE" && ! -e "$LOCAL_STAGE/Nexo.app" ]] || {
        echo "Use an existing staging directory without a Nexo.app." >&2; exit 2
    }
    [[ "$LOCAL_DATA_ROOT" == /* && -d "$LOCAL_DATA_ROOT" ]] || {
        echo "Use the absolute path of the existing Nexo workspace." >&2; exit 2
    }
elif [[ "${1:-}" == "--local-candidate" && $# == 2 && "$2" =~ '^[A-Za-z0-9_-]+$' ]]; then
    BUILD_DIR="$PROJECT_DIR/build/local-candidates/$2"
    BUNDLE_ID="studio.voltfigure.isolated-qa.${2//_/-}"
    DISPLAY_NAME='Nexo QA'
    APP_NAME='Nexo QA'
    NEXO_BUILD_FLAGS=(-Onone -D NEXO_ISOLATED_QA)
    [[ ! -e "$BUILD_DIR/$APP_NAME.app" ]] || { echo "Candidate already exists: $BUILD_DIR/$APP_NAME.app" >&2; exit 1; }
    QA_DATA="$BUILD_DIR/native-data"
    [[ ! -L "$QA_DATA" && ! -L "$QA_DATA/settings.json" ]] || { echo "QA data cannot be a symlink" >&2; exit 1; }
    mkdir -p "$QA_DATA"
    if [[ ! -e "$QA_DATA/settings.json" ]]; then
        (umask 077; setopt noclobber; print -r -- '{"networkMode":"offline","preferences":{"providerSharksEnabled":false}}' > "$QA_DATA/settings.json")
    fi
elif [[ $# != 0 ]]; then
    echo "Usage: build.sh [--store-shell [ABSOLUTE_OUTPUT_DIR] | --local-candidate NAME | --local-install-stage DIRECTORY DATA_ROOT]" >&2
    exit 2
fi
FINAL_APP="${LOCAL_STAGE:-$BUILD_DIR}/$APP_NAME.app"
SIGN_IDENTITY="${NEXO_MACOS_SIGN_IDENTITY:-}"
if [[ "${1:-}" != "--store-shell" && -z "$SIGN_IDENTITY" ]]; then
    SIGN_IDENTITY="$("$VOLT_RELEASE_PYTHON" - <<'PY'
import re
import subprocess
import sys

listing = subprocess.check_output(['/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning'], text=True)
identities = dict(re.findall(r'^\s*\d+\) ([A-F0-9]{40}) "(Apple Development:[^"]+)"', listing, re.M))
installed = subprocess.run(['/usr/bin/codesign', '-dvv', '/Applications/Nexo.app'], capture_output=True, text=True)
previous = re.search(r'^Authority=(Apple Development:.+)$', installed.stderr, re.M)
eligible = [key for key, name in identities.items() if previous is None or name == previous[1]]
if len(eligible) != 1:
    sys.exit('无法确定本机开发签名。请在 Xcode 配置 Apple Development 证书，或设置 NEXO_MACOS_SIGN_IDENTITY。')
print(eligible[0])
PY
)"
fi
if [[ "${1:-}" != "--store-shell" && "$SIGN_IDENTITY" == "-" ]]; then
    echo "本机试用版本需要可验证的开发签名。" >&2
    exit 1
fi
mkdir -p "$BUILD_DIR/module-cache" "$BUILD_DIR/swift-tmp"
STAGE_DIR="$(mktemp -d "${LOCAL_STAGE:-$BUILD_DIR}/.nexo-build.XXXXXX")"
trap 'rm -rf "$STAGE_DIR"' EXIT
# Finder can attach metadata as soon as it sees a directory named .app.
APP_DIR="$STAGE_DIR/Nexo"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
export CLANG_MODULE_CACHE_PATH="$BUILD_DIR/module-cache"
export SWIFT_MODULECACHE_PATH="$BUILD_DIR/module-cache"
export TMPDIR="$BUILD_DIR/swift-tmp/"
if [[ "${NEXO_SWIFT_ALREADY_SANDBOXED:-}" == 1 ]]; then NEXO_BUILD_FLAGS+=(-disable-sandbox); fi
if [[ -d /Applications/Xcode.app/Contents/Developer ]]; then export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer; fi
# Compile a stable source snapshot when multiple edits are active in the workspace.
/usr/bin/ditto "$SCRIPT_DIR/Sources" "$STAGE_DIR/Sources"
xcrun --sdk macosx swiftc -swift-version 5 -target "$(uname -m)-apple-macos14.0" -parse-as-library "${NEXO_BUILD_FLAGS[@]}" -module-cache-path "$BUILD_DIR/module-cache" "$STAGE_DIR"/Sources/**/*.swift -o "$APP_DIR/Contents/MacOS/Nexo" -framework SwiftUI -framework AppKit -framework Security -framework LocalAuthentication -framework WebKit -framework PDFKit -framework AVFoundation
cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>NSMicrophoneUsageDescription</key><string>录入实验说明，在本机转成可编辑文字。</string><key>CFBundleName</key><string>$APP_NAME</string><key>CFBundleDisplayName</key><string>$DISPLAY_NAME</string><key>CFBundleIdentifier</key><string>$BUNDLE_ID</string><key>CFBundleExecutable</key><string>Nexo</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleIconFile</key><string>Nexo.icns</string><key>CFBundleShortVersionString</key><string>$VOLT_VERSION</string><key>LSMinimumSystemVersion</key><string>14.0</string><key>NSHighResolutionCapable</key><true/></dict></plist>
PLIST
"$VOLT_RELEASE_PYTHON" - "$APP_DIR/Contents" "$PROJECT_DIR/shared/locales/ui.json" <<'PY'
import json
import plistlib
import sys
from pathlib import Path

contents = Path(sys.argv[1])
locales = json.loads(Path(sys.argv[2]).read_text())
info_file = contents / 'Info.plist'
info = plistlib.loads(info_file.read_bytes())
info['CFBundleLocalizations'] = list(locales)
info['CFBundleDevelopmentRegion'] = 'zh-Hans'
info_file.write_bytes(plistlib.dumps(info))
key = 'NSMicrophoneUsageDescription'
for language, strings in locales.items():
    directory = contents / 'Resources' / (language + '.lproj')
    directory.mkdir(exist_ok=True)
    (directory / 'InfoPlist.strings').write_bytes(plistlib.dumps({key: strings[info[key]]}, fmt=plistlib.FMT_BINARY))
PY
NEXO_SUPPORT_URL="$(/usr/bin/plutil -extract bugs.url raw -o - "$PROJECT_DIR/package.json")"
if [[ -n "$LOCAL_STAGE" && -n "${NEXO_LOCAL_BUILD_NUMBER:-}" ]]; then
    /usr/bin/plutil -insert CFBundleVersion -string "$NEXO_LOCAL_BUILD_NUMBER" "$APP_DIR/Contents/Info.plist"
fi
/usr/bin/plutil -insert NexoSupportURL -string "$NEXO_SUPPORT_URL" "$APP_DIR/Contents/Info.plist"
if [[ -n "${NEXO_MANAGED_GATEWAY_URL:-}" ]]; then
    /usr/bin/plutil -insert NexoManagedGatewayURL -string "$NEXO_MANAGED_GATEWAY_URL" "$APP_DIR/Contents/Info.plist"
fi
cp "$PROJECT_DIR/resources/brand/Nexo.icns" "$APP_DIR/Contents/Resources/Nexo.icns"
cp "$PROJECT_DIR/resources/brand/BrandMark.pdf" "$APP_DIR/Contents/Resources/BrandMark.pdf"
mkdir -p "$APP_DIR/Contents/Resources/ambient"
cp "$PROJECT_DIR/resources/ambient/"{LICENSE.txt,SOURCE.json} "$APP_DIR/Contents/Resources/ambient/"
/usr/bin/ditto "$PROJECT_DIR/resources/ambient/companion" "$APP_DIR/Contents/Resources/ambient/companion"
cp "$PROJECT_DIR/windows/ui/research-space.js" "$APP_DIR/Contents/Resources/research-space.js"
cp "$PROJECT_DIR/shared/design-tokens.json" "$APP_DIR/Contents/Resources/design-tokens.json"
cp "$PROJECT_DIR/shared/locales/ui.json" "$APP_DIR/Contents/Resources/ui-locales.json"
NEXO_ARCH="$(uname -m)"
[[ "$NEXO_ARCH" != x86_64 ]] || NEXO_ARCH=x64
NEXO_NODE="${VOLTF_NODE:-$PROJECT_DIR/runtime/darwin-$NEXO_ARCH/node/bin/node}"
catalog_flags=()
if [[ "${1:-}" == "--store-shell" ]]; then catalog_flags+=(--store); fi
"$NEXO_NODE" "$PROJECT_DIR/scripts/build-official-agents.cjs" "$APP_DIR/Contents/Resources/agent-catalog" "${catalog_flags[@]}"
printf '%s\n' "$PROJECT_DIR" > "$APP_DIR/Contents/Resources/project-root.txt"
if [[ -n "$LOCAL_DATA_ROOT" ]]; then
    printf '%s\n' "$LOCAL_DATA_ROOT" > "$APP_DIR/Contents/Resources/data-root.txt"
fi
/usr/bin/codesign --force --sign "${SIGN_IDENTITY:--}" --timestamp=none "$APP_DIR"
/usr/bin/codesign --verify --deep --strict "$APP_DIR"

"$VOLT_RELEASE_PYTHON" - "$APP_DIR" "$FINAL_APP" <<'PYTHON'
import ctypes
import os
from pathlib import Path
import sys

source, target = map(Path, sys.argv[1:])
if target.is_symlink() or (target.exists() and not target.is_dir()):
    raise RuntimeError(f'Unexpected application path: {target}')
if not target.exists():
    source.rename(target)
else:
    # Exchange complete directories, so failed or overlapping builds never leave
    # a partially built app at the launch path. The trap removes the old bundle.
    rename_swap = 0x00000002
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    if rename(os.fsencode(source), os.fsencode(target), rename_swap) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), target)
PYTHON
echo "Built: $FINAL_APP"
