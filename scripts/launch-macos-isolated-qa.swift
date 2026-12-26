import AppKit
import Foundation
import Security

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func run(_ program: String, _ arguments: [String]) -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: program)
    process.arguments = arguments
    do { try process.run() } catch { fail(error.localizedDescription) }
    process.waitUntilExit()
    return process.terminationStatus
}

func verifyBundle(_ target: URL, localWorkbench: Bool) -> Bool {
    let arguments = ["--verify", "--deep", "--strict", target.path]
    let finderInfo = "com.apple.FinderInfo"
    if !localWorkbench { return run("/usr/bin/codesign", arguments) == 0 }
    func check() -> (valid: Bool, diagnostic: Data) {
        let process = Process(), errors = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
        process.arguments = arguments
        process.standardError = errors
        do { try process.run() } catch { fail(error.localizedDescription) }
        let diagnostic = errors.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus == 0, diagnostic)
    }
    var result = check()
    if result.valid { return true }
    func finderMetadataError() -> Bool {
        String(decoding: result.diagnostic, as: UTF8.self).contains("resource fork, Finder information")
    }
    guard finderMetadataError(), getxattr(target.path, finderInfo, nil, 0, 0, XATTR_NOFOLLOW) > 0 else {
        FileHandle.standardError.write(result.diagnostic)
        return false
    }
    // Desktop sync can restore this cosmetic attribute while codesign reads the
    // local bundle. Retry only that specific failure and require a full strict pass.
    let removeFinderInfo = { _ = removexattr(target.path, finderInfo, XATTR_NOFOLLOW) }
    let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
    timer.setEventHandler(handler: removeFinderInfo)
    timer.schedule(deadline: .now(), repeating: .milliseconds(1), leeway: .nanoseconds(0))
    timer.resume()
    defer { timer.cancel() }
    for _ in 0..<4 {
        removeFinderInfo()
        result = check()
        if result.valid { return true }
        if !finderMetadataError() { break }
    }
    FileHandle.standardError.write(result.diagnostic)
    return false
}

let arguments = Array(CommandLine.arguments.dropFirst())
let verifyOnly = arguments.count == 2 && arguments[0] == "--verify-workbench"
let workbench = arguments.count == 2 && (arguments[0] == "--workbench" || verifyOnly)
guard arguments.count == 1 || workbench, let appPath = arguments.last else {
    fail("Specify an isolated Nexo QA app or --workbench with the local development app.")
}
let verifiedRoot = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/Research Assistant QA").resolvingSymlinksInPath()
let target = URL(fileURLWithPath: appPath).resolvingSymlinksInPath().standardizedFileURL
guard target.pathExtension == "app", let bundle = Bundle(url: target),
      let bundleID = bundle.bundleIdentifier, let executable = bundle.executableURL else {
    fail("Could not identify the Nexo application.")
}
if workbench {
    let project = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    let expected = project.appendingPathComponent("build/macos/Nexo.app").resolvingSymlinksInPath().standardizedFileURL
    guard target.path == expected.path, bundleID == "studio.voltfigure.native" else {
        fail("Expected the development app built in this project.")
    }
} else if !target.path.hasPrefix(verifiedRoot.path + "/") ||
    !(bundleID.hasPrefix("studio.voltfigure.isolated-qa.") || bundleID.hasPrefix("studio.nexo.store.")) {
    fail("The preview must be an isolated Nexo QA bundle.")
}
guard verifyBundle(target, localWorkbench: workbench) else {
    fail("The new candidate did not pass signature verification.")
}
do {
    let attributes = Process()
    let output = Pipe()
    attributes.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
    attributes.arguments = [target.path]
    attributes.standardOutput = output
    do { try attributes.run() } catch { fail(error.localizedDescription) }
    let attributeNames = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    attributes.waitUntilExit()
    guard attributes.terminationStatus == 0 else { fail("无法检查 Nexo 的启动状态。") }
    if attributeNames.split(separator: "\n").contains("com.apple.quarantine"),
       run("/usr/sbin/spctl", ["--assess", "--type", "execute", target.path]) != 0 {
        fail("macOS 未批准打开此副本。请使用本机签名的安装版，或经 Apple 公证的分发版。")
    }
}

if verifyOnly { print("Verified " + target.path); exit(0) }

func nexoApps() -> [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter { app in
        guard !app.isTerminated, let url = app.bundleURL else { return false }
        let id = app.bundleIdentifier ?? ""
        return id == "studio.voltfigure.native" || id.hasPrefix("studio.voltfigure.isolated-qa.")
            || id.hasPrefix("studio.nexo.store.") || url.lastPathComponent == "NexoFlowUITests-Runner.app"
    }
}

guard let builtAt = try executable.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate else {
    fail("Could not read the build date of the Nexo executable.")
}
// macOS can run the same signed build from a private AppTranslocation mount.
func signingHash(_ url: URL) -> Data? {
    var code: SecStaticCode?
    var info: CFDictionary?
    guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
          SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess else { return nil }
    return (info as NSDictionary?)?[kSecCodeInfoUnique] as? Data
}
let targetHash = signingHash(target)
func isCurrent(_ app: NSRunningApplication) -> Bool {
    guard app.bundleIdentifier == bundleID, (app.launchDate ?? .distantPast) >= builtAt,
          let url = app.bundleURL?.resolvingSymlinksInPath().standardizedFileURL else { return false }
    if url.path == target.path { return true }
    return workbench && url.pathComponents.contains("AppTranslocation")
        && targetHash != nil && signingHash(url) == targetHash
}

let running = nexoApps()
let reusable = running.first(where: isCurrent)
let previous = running.filter { $0.processIdentifier != reusable?.processIdentifier }
for app in previous { _ = app.terminate() }
let deadline = Date().addingTimeInterval(15)
while previous.contains(where: { !$0.isTerminated }), Date() < deadline {
    RunLoop.current.run(until: Date().addingTimeInterval(0.15))
}
guard previous.allSatisfy(\.isTerminated), nexoApps().allSatisfy(isCurrent) else {
    fail("请先完成旧 Nexo 窗口中的保存或退出确认，再打开新版。")
}
if let reusable {
    _ = reusable.activate(options: [])
} else {
    guard run("/usr/bin/open", [target.path]) == 0 else { fail("macOS did not open the validated Nexo preview.") }
}
let launchDeadline = Date().addingTimeInterval(12)
var launched: NSRunningApplication?
repeat {
    launched = nexoApps().first(where: isCurrent)
    if launched == nil { RunLoop.current.run(until: Date().addingTimeInterval(0.15)) }
} while launched == nil && Date() < launchDeadline
guard let launched, isCurrent(launched), nexoApps().count == 1 else { fail("Could not confirm a single running Nexo instance.") }
let readyDeadline = Date().addingTimeInterval(10)
while !launched.isFinishedLaunching && !launched.isTerminated && Date() < readyDeadline {
    RunLoop.current.run(until: Date().addingTimeInterval(0.15))
}
guard !launched.isTerminated, launched.isFinishedLaunching else {
    fail("macOS 尚未完成打开 Nexo，请查看系统的打开提示。")
}
let closed = previous.map { ["bundleId": $0.bundleIdentifier ?? "", "pid": Int($0.processIdentifier)] as [String: Any] }
let result: [String: Any] = ["app": target.path, "bundleId": bundleID, "pid": Int(launched.processIdentifier),
    "finishedLaunching": launched.isFinishedLaunching, "closed": closed, "otherRunningNexo": 0]
let json = try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
print(String(decoding: json, as: UTF8.self))
