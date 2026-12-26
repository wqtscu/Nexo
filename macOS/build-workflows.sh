#!/bin/zsh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ARCH="$(uname -m)"
[[ "$ARCH" != x86_64 ]] || ARCH=x64
RUNTIME="$PROJECT_DIR/runtime/darwin-$ARCH"
NODE="$RUNTIME/node/bin/node"
PYTHON="$RUNTIME/python/bin/python3"
[[ -x "$NODE" && -x "$PYTHON" ]] || { print -u2 '缺少已核验的 Nexo Node 与 Python 运行时。'; exit 1; }
VERSION="$("$NODE" -p 'require(process.argv[1]).version' "$PROJECT_DIR/package.json")"
[[ "$VERSION" =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || { print -u2 '应用版本无效。'; exit 1; }
BUILD_DIR="$PROJECT_DIR/build/workflow-candidates/standalone"
BUNDLE_ID=studio.voltfigure.workflow-qa.standalone
if [[ "${1:-}" == "--workflow-candidate" && $# == 2 && "$2" =~ '^[A-Za-z0-9_-]+$' ]]; then
    BUILD_DIR="$PROJECT_DIR/build/workflow-candidates/$2"
    BUNDLE_ID="studio.voltfigure.workflow-qa.${2//_/-}"
elif [[ $# != 0 ]]; then
    print -u2 'Usage: build-workflows.sh [--workflow-candidate NAME]'
    exit 2
fi
FINAL_APP="$BUILD_DIR/Nexo.app"
mkdir -p "$BUILD_DIR/module-cache" "$BUILD_DIR/swift-tmp"
export TMPDIR="$BUILD_DIR/swift-tmp"
export CLANG_MODULE_CACHE_PATH="$BUILD_DIR/module-cache"
export SWIFT_MODULECACHE_PATH="$BUILD_DIR/module-cache"
if [[ -d /Applications/Xcode.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
typeset -a MACRO_FLAGS
MACRO_FLAGS=()
if [[ "${NEXO_SWIFT_ALREADY_SANDBOXED:-}" == 1 ]]; then
    MACRO_FLAGS=(-disable-sandbox)
fi
STAGE_DIR="$(mktemp -d "$BUILD_DIR/.nexo-workflows.XXXXXX")"
trap 'rm -rf "$STAGE_DIR"' EXIT
APP="$STAGE_DIR/Nexo"
CORE="$APP/Contents/Resources/core"
mkdir -p "$APP/Contents/MacOS" "$CORE/app/runtime" "$CORE/app/models" "$CORE/app/workflows" "$CORE/shared"

xcrun --sdk macosx swiftc -swift-version 5 -target "$(uname -m)-apple-macos14.0" -parse-as-library -O -whole-module-optimization -Xlinker -x -D NEXO_WORKFLOW_ONLY \
    "${MACRO_FLAGS[@]}" -module-cache-path "$BUILD_DIR/module-cache" "$SCRIPT_DIR"/Sources/Workflows/{NexoWorkflowApp,WorkflowGraphEditor,WorkflowWorkspace,WorkflowInputFields}.swift \
    "$SCRIPT_DIR"/Sources/App/{Bridge,StoreConfiguration}.swift -framework AppKit -framework SwiftUI -framework CFNetwork \
    -o "$APP/Contents/MacOS/Nexo"

cp "$PROJECT_DIR/package.json" "$CORE/"
cp "$PROJECT_DIR/shared/model-options.json" "$CORE/shared/"
cp "$PROJECT_DIR"/app/models/{model-options,providers}.cjs "$CORE/app/models/"
cp "$PROJECT_DIR"/app/runtime/{platform,worker-client}.cjs "$CORE/app/runtime/"
cp "$PROJECT_DIR"/app/workflows/*.{cjs,py} "$CORE/app/workflows/"
cp "$PROJECT_DIR/resources/brand/Nexo.icns" "$APP/Contents/Resources/"
"$PYTHON" -I -B - "$RUNTIME" "$CORE/runtime/darwin-$ARCH" <<'PY'
from pathlib import Path
from shutil import copy2, copytree, ignore_patterns
import sys

source, destination = map(Path, sys.argv[1:])
(destination / 'node/bin').mkdir(parents=True)
for relative in ('node/bin/node', 'node/LICENSE', 'node/provenance.json'):
    copy2(source / relative, destination / relative)
python = destination / 'python'
copytree(source / 'python/bin', python / 'bin', symlinks=True)
stdlib = f'python{sys.version_info.major}.{sys.version_info.minor}'
copytree(source / f'python/lib/{stdlib}', python / f'lib/{stdlib}', symlinks=True,
         ignore=ignore_patterns('site-packages', '__pycache__', 'test', 'tests', 'tkinter', '_tkinter*', 'turtledemo', 'idlelib', 'ensurepip'))
for library in (source / 'python/lib').glob('libpython*.dylib'):
    copy2(library, python / 'lib' / library.name, follow_symlinks=False)
for name in ['LICENSE.txt', 'provenance.json']:
    copy2(source / 'python' / name, python / name)
PY
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Nexo</string>
<key>CFBundleDisplayName</key><string>Nexo（内索）</string>
<key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
<key>CFBundleExecutable</key><string>Nexo</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>Nexo.icns</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string>
<key>CFBundleVersion</key><string>$VERSION</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleDocumentTypes</key><array><dict>
<key>CFBundleTypeName</key><string>Nexo workflow package</string>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>LSItemContentTypes</key><array><string>studio.voltfigure.workflow-bundle</string><string>studio.voltfigure.workflow-task</string><string>studio.voltfigure.workflow-catalog</string></array>
</dict></array>
<key>UTExportedTypeDeclarations</key><array>
<dict><key>UTTypeIdentifier</key><string>studio.voltfigure.workflow-bundle</string><key>UTTypeDescription</key><string>Nexo workflow</string>
<key>UTTypeConformsTo</key><array><string>public.json</string></array>
<key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array><string>nexoworkflow</string></array></dict></dict>
<dict><key>UTTypeIdentifier</key><string>studio.voltfigure.workflow-task</string><key>UTTypeDescription</key><string>Nexo benchmark</string>
<key>UTTypeConformsTo</key><array><string>public.json</string></array>
<key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array><string>nexotask</string></array></dict></dict>
<dict><key>UTTypeIdentifier</key><string>studio.voltfigure.workflow-catalog</string><key>UTTypeDescription</key><string>Nexo workflow catalog</string>
<key>UTTypeConformsTo</key><array><string>public.json</string></array>
<key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array><string>nexocatalog</string></array></dict></dict>
</array>
</dict></plist>
PLIST
/usr/bin/codesign --force --sign - "$APP"
/usr/bin/codesign --verify --deep --strict "$APP"
"$PYTHON" -I -B - "$APP" "$FINAL_APP" <<'PY'
from pathlib import Path
import ctypes
import os
import sys

source, target = map(Path, sys.argv[1:])
if target.is_symlink() or (target.exists() and not target.is_dir()):
    raise ValueError(f'Unexpected build output path: {target}')
if not target.exists():
    source.rename(target)
else:
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    if rename(os.fsencode(source), os.fsencode(target), 0x00000002) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), target)
PY
print -r -- "Built: $FINAL_APP"
