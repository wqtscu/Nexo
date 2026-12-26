@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0.." || exit /b 1
set "NODE_OPTIONS="
set "NODE_PATH="
if not exist "runtime\node\node.exe" (
 echo Nexo runtime missing. Extract the entire ZIP to a local folder first.
 popd
 pause
 exit /b 2
)
"runtime\node\node.exe" "windows\acceptance.cjs"
set "rc=%errorlevel%"
popd
echo Exit code %rc%. Read HANDOFF-STATUS.md and report.json in the QA directory above.
pause
exit /b %rc%
