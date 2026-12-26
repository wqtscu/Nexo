#!/bin/zsh
# Offscreen SwiftUI + the real local core, using only the repository's public CSV.
set -euo pipefail
umask 077
root="${0:A:h:h}"
runtime="${NEXO_MAC_RUNTIME:-$root/runtime/darwin-arm64}"
runtime="${runtime:A}"
[[ -x "$runtime/node/bin/node" && -x "$runtime/python/bin/python3" ]] || { print -u2 "Missing local arm64 runtime"; exit 2; }
if (( $# > 1 )); then print -u2 "Usage: $0 [new-evidence-directory]"; exit 2; fi
destination="${1:-}"
if [[ -n "$destination" ]]; then
  destination="${destination:A}"
  [[ ! -e "$destination" && ! -L "$destination" && -d "${destination:h}" ]] || { print -u2 "Choose a new evidence directory"; exit 2; }
fi
work=$(/usr/bin/mktemp -d /private/tmp/nexo-eis-test.XXXXXX)
trap '/bin/rm -rf -- "$work"' EXIT
/bin/mkdir -p "$work"/{home,tmp,native,workflows,modules,results}
python=/Library/Developer/CommandLineTools/usr/bin/python3
/usr/bin/env -i HOME="$work/home" PATH=/usr/bin:/bin "$python" -I -B - "$work" "$root" "$runtime" <<'OFFLINE_PROFILE'
import json, sys
from pathlib import Path
work, source, runtime = map(Path, sys.argv[1:])
# Permit the program and its runtime when they reside in a developer home.
# Personal state, networking and the credential service stay inaccessible.
program = [source / n for n in ("app","backend","shared","resources","macOS/Sources","macOS/Tests","workflows/official")]
readable = " ".join("(subpath " + json.dumps(str(p)) + ")" for p in [runtime,*program])
metadata = " ".join("(literal " + json.dumps(str(source / f)) + ")" for f in ("package.json","requirements-verified.txt"))
profile = ["(version 1)", "(allow default)", "(deny network*)", '(deny file-read-data (subpath "/Users"))',
           f"(allow file-read-data {readable} {metadata})", "(deny file-write*)",
           "(allow file-write* (subpath " + json.dumps(str(work)) + ') (literal "/dev/null"))',
           '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))']
(work/"offline.sb").write_text("\n".join(profile) + "\n")
(work/"native/settings.json").write_text(json.dumps({"networkMode":"offline","literatureOnline":False,
    "preferences":{"providerSharksEnabled":False,"language":"zh-Hans"}}))
OFFLINE_PROFILE
bounded=(/usr/bin/env -i HOME="$work/home" CFFIXED_USER_HOME="$work/home" TMPDIR="$work/tmp/" XDG_CACHE_HOME="$work/home/cache"
  PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG=en_US.UTF-8 DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
  VOLTF_ROOT="$root" VOLTF_NATIVE_DATA="$work/native" NEXO_WORKFLOW_DATA="$work/workflows"
  VOLTF_NODE="$runtime/node/bin/node" VOLTF_PYTHON="$runtime/python/bin/python3" PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1
  /usr/bin/sandbox-exec -f "$work/offline.sb")
sources=("$root"/macOS/Sources/**/*.swift)
sources=(${sources:#*App/NexoApp.swift})
# Compiler macros inherit the enclosing offline profile too.
if ! "${bounded[@]}" /usr/bin/xcrun --sdk macosx swiftc -swift-version 5 -Onone -whole-module-optimization -disable-sandbox \
    -target arm64-apple-macos14.0 -parse-as-library -module-cache-path "$work/modules" "${sources[@]}" \
    "$root/macOS/Tests/BatteryEISSelectionTests.swift" -o "$work/test" -framework SwiftUI -framework AppKit \
    -framework Security -framework LocalAuthentication -framework WebKit -framework PDFKit -framework AVFoundation > "$work/build.log" 2>&1; then
  /usr/bin/grep -A4 'error:' "$work/build.log" >&2 || /usr/bin/tail -15 "$work/build.log" >&2
  exit 1
fi
cd "$root"
if ! "${bounded[@]}" "$work/test" "$work/results" > "$work/run.log" 2>&1; then
  /usr/bin/grep 'Battery EIS QA:' "$work/run.log" >&2 || /usr/bin/tail -8 "$work/run.log" >&2
  exit 1
fi
/usr/bin/grep '^Three cells:' "$work/run.log"
archive_status=0
"${bounded[@]}" "$python" -I -B "$root/macOS/Tests/verify_battery_eis_plots.py" "$root/resources/samples/keysight_eis.csv" "$work/results" || archive_status=$?
if (( archive_status != 0 && archive_status != 3 )); then exit "$archive_status"; fi
if [[ -n "$destination" ]]; then
  /bin/mkdir "$destination"
  /bin/mkdir "$destination/ID01" "$destination/ID02"
  /bin/cp "$work/results/selected/"{figure.svg,impedance.csv,input.csv,report.json} "$destination/ID01/"
  /bin/cp "$work/results/switched/"{figure.svg,impedance.csv,input.csv,report.json} "$destination/ID02/"
  /bin/cp "$work/results"/{checks.json,multi-unselected.png,multi-ID01.png,single.png} "$destination/"
fi
exit "$archive_status"
