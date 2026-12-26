#!/bin/bash
# Never install a candidate or launch the user's Nexo. Sign only a temporary independent test host.
set -euo pipefail
usage() { echo 'Usage: verify.sh [--rehearse] /path/to/Nexo.app NEW_RECEIPT.json' >&2; exit 2; }
mode=--require-sonoma
if [[ "${1:-}" = --rehearse ]]; then mode=--rehearse; shift; fi
[[ $# = 2 ]] || usage
host=$(/usr/bin/sw_vers -productVersion)
[[ $(/usr/bin/uname -m) = arm64 ]] || { echo 'Apple silicon required.' >&2; exit 1; }
[[ "$host" = 14.* || "$mode" = --rehearse ]] || { echo "Requires macOS 14. This Mac runs $host." >&2; exit 1; }
candidate=$(cd "$1" && pwd -P)
report=$2
[[ ! -e "$report" && ! -L "$report" ]] || { echo 'Select an unused receipt name.' >&2; exit 1; }
output=$(cd "$(dirname "$report")" && pwd -P)
kit=$(cd "$(dirname "$0")" && pwd -P)
[[ -x "$kit/RuntimeCheck" && -f "$candidate/Contents/Resources/voltfigure-core/shared/server.cjs" ]] || usage
/usr/bin/codesign --verify --deep --strict "$candidate"
if /usr/bin/xattr -p com.apple.quarantine "$candidate" >/dev/null 2>&1; then /usr/sbin/spctl --assess --type execute "$candidate"; fi
if /usr/bin/xattr -p com.apple.quarantine "$kit/RuntimeCheck" >/dev/null 2>&1; then /usr/sbin/spctl --assess --type execute "$kit/RuntimeCheck"; fi
original="$candidate/Contents/Info.plist"
get() { /usr/libexec/PlistBuddy -c "Print :$1" "$original"; }
[[ $(get CFBundleExecutable) = Nexo ]] || usage
version=$(get CFBundleShortVersionString); build=$(get CFBundleVersion); bundle_id=$(get CFBundleIdentifier)
digest=$(/usr/bin/shasum -a 256 "$candidate/Contents/MacOS/Nexo" | /usr/bin/cut -d' ' -f1)
work=$(mktemp -d "$output/.nexo-runtime.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
probe="$work/RuntimeCheck"
# A copy-on-write clone on APFS keeps the main app untouched. Ditto handles a separate filesystem.
/bin/cp -cR "$candidate" "$probe" 2>/dev/null || /usr/bin/ditto "$candidate" "$probe"
# Desktop's File Provider can attach Finder display metadata to a new clone.
# Remove only cosmetic metadata on the temporary host. Keep security attributes.
/usr/bin/xattr -dr com.apple.FinderInfo "$probe" 2>/dev/null || true
/usr/bin/xattr -dr com.apple.ResourceFork "$probe" 2>/dev/null || true
/usr/bin/codesign --verify --deep --strict "$probe"
plist="$probe/Contents/Info.plist"
rm "$probe/Contents/MacOS/Nexo"
cp "$kit/RuntimeCheck" "$probe/Contents/MacOS/RuntimeCheck"
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier studio.nexo.qa.minimum-system' "$plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleExecutable RuntimeCheck' "$plist"
/usr/libexec/PlistBuddy -c 'Add :LSBackgroundOnly bool true' "$plist"
cat > "$work/probe.entitlements" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.app-sandbox</key><true/></dict></plist>
PLIST
/usr/bin/codesign --force --sign - --entitlements "$work/probe.entitlements" "$probe"
/usr/bin/codesign --verify --deep --strict "$probe"
mv "$probe" "$work/RuntimeCheck.app"
probe="$work/RuntimeCheck.app"
"$probe/Contents/MacOS/RuntimeCheck" "$mode" "$version" "$build" "$digest" "$bundle_id" > "$work/result.json"
/usr/bin/codesign --verify --deep --strict "$candidate"
# The report and staging folder share a volume. Publish only a complete, previously absent receipt.
ln "$work/result.json" "$report"
cat "$report"
