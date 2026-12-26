import Foundation
import CFNetwork
import AppKit
import Darwin

enum CoreBridgeError: LocalizedError {
    case startupTimedOut, requestTimedOut, stopped, responseBudget, requestBudget
    var errorDescription: String? {
        switch self {
        case .startupTimedOut: return "等待本地工作区响应超时。请重试；如果系统正在显示文件夹访问提示，请先完成该提示。已有资料会保留。"
        case .requestTimedOut: return "读取本地工作区超时，请重试；已保存的结果不受影响。"
        case .stopped: return "本地核心已停止，请重新连接；已保存的工作区会保留。"
        case .responseBudget: return "本地响应超过大小限制，核心已停止；请重新连接。"
        case .requestBudget: return "请求超过本地核心的 2 MB 限制，请减少本次内容后重试。"
        }
    }
}

// Own only this launched process. No process-name scans or unrelated PID signals.
// A blocked Node may not handle SIGTERM while waiting on a system permission.
private final class CoreProcessLifetime {
    let process = Process()
    let input = Pipe(), output = Pipe(), errors = Pipe()
    let writer = DispatchQueue(label:"studio.voltfigure.core-input")
    private let lock = NSLock()
    private var stopped = false
    let grace: TimeInterval
    init(grace: TimeInterval) { self.grace = grace }
    func stop(waitForExit: Bool = false) {
        lock.lock();let wasStopped=stopped;stopped=true;lock.unlock()
        if !wasStopped {
            output.fileHandleForReading.readabilityHandler=nil
            errors.fileHandleForReading.readabilityHandler=nil
            if process.isRunning {
                process.terminate()
                let child=process
                DispatchQueue.global(qos:.utility).asyncAfter(deadline:.now()+grace) {
                    if child.isRunning { _ = Darwin.kill(child.processIdentifier,SIGKILL) }
                }
            }
            // Never block the UI closing a pipe while another thread is writing.
            writer.async { [input] in try? input.fileHandleForWriting.close() }
        }
        if waitForExit {
            // Only applicationWillTerminate uses this bounded wait. Its process
            // is about to exit, so a queued fallback alone would never run.
            let deadline=Date().addingTimeInterval(grace)
            while process.isRunning && Date()<deadline {usleep(10_000)}
            if process.isRunning {_ = Darwin.kill(process.processIdentifier,SIGKILL)}
            let reapingDeadline=Date().addingTimeInterval(0.25)
            while process.isRunning && Date()<reapingDeadline {usleep(10_000)}
        }
    }
    deinit { stop() }
}

// Pending JSON Lines requests and events
// are confined to the main actor; pipe reads/writes never block that actor.
final class CoreBridge {
    private struct Pending {
        let continuation: CheckedContinuation<[String:Any], Error>
        let deadline: DispatchWorkItem?
    }
    private let child: CoreProcessLifetime
    private var pending: [String: Pending] = [:]
    private var buffer = Data()
    private let lock = NSLock()
    private var followsLocalProxy = false
    private var bootstrapped = false
    private var stopped = false
    private let startupTimeout: TimeInterval
    var onEvent: ((String, [String:Any]) -> Void)?
    var onDisconnect: ((String) -> Void)?
    let root: URL
    init(root: URL, dataRoot: URL? = nil, startupTimeout: TimeInterval = 20, shutdownGrace: TimeInterval = 1.5,
         serverScript: String = "shared/server.cjs", serverArguments: [String] = [], workflowDirectory: URL? = nil) throws {
        self.root = root;self.startupTimeout=startupTimeout
        child=CoreProcessLifetime(grace:shutdownGrace)
        let process=child.process
        #if arch(arm64)
        let runtime=root.appendingPathComponent("runtime/darwin-arm64")
        #else
        let runtime=root.appendingPathComponent("runtime/darwin-x64")
        #endif
        let bundledNode=runtime.appendingPathComponent("node/bin/node")
        let candidates = StoreConfiguration.enabled ? [bundledNode.path] :
            [ProcessInfo.processInfo.environment["VOLTF_NODE"], bundledNode.path, "/opt/homebrew/bin/node", "/usr/local/bin/node"].compactMap{$0}
        guard let node = candidates.first(where:{FileManager.default.isExecutableFile(atPath:$0)}) else {throw NSError(domain:"VoltFigure",code:1,userInfo:[NSLocalizedDescriptionKey:"找不到 Node 运行时。请查看项目 README.md。"])}
        process.executableURL = URL(fileURLWithPath:node)
        process.arguments = [root.appendingPathComponent(serverScript).path] + serverArguments
        process.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        env["VOLTF_ROOT"] = root.path
        if let dataRoot {env["VOLTF_NATIVE_DATA"]=dataRoot.path}
        if let workflowDirectory {env["NEXO_WORKFLOW_DATA"]=workflowDirectory.path}
        let bundledPython=runtime.appendingPathComponent("python/bin/python3")
        if StoreConfiguration.enabled {
            guard dataRoot != nil, FileManager.default.isExecutableFile(atPath:bundledPython.path) else {
                throw NSError(domain:"Nexo",code:3,userInfo:[NSLocalizedDescriptionKey:"商店构建缺少受管工作区或内置 Python。"])
            }
            env = env.filter { ["HOME","TMPDIR","LANG","LC_ALL","USER","LOGNAME"].contains($0.key) }
            env["PATH"]="/usr/bin:/bin"
            env["NEXO_STORE_BUILD"]="1"
            env["VOLTF_ROOT"]=root.path
            env["VOLTF_NATIVE_DATA"]=dataRoot?.path
            env["VOLTF_PYTHON"]=bundledPython.path
        }
        if env["VOLTF_PYTHON"] == nil, FileManager.default.isExecutableFile(atPath:bundledPython.path) {env["VOLTF_PYTHON"]=bundledPython.path}
        if Bundle.main.object(forInfoDictionaryKey:"CFBundleExecutable") as? String == "Nexo" {
            env["NEXO_EMBEDDING_HOST"] = Bundle.main.executableURL?.path
            env["NEXO_SAMPLE_LABEL_HOST"] = Bundle.main.executableURL?.path
        }
        if serverScript == "shared/server.cjs",
           let catalog = Bundle.main.resourceURL?.appendingPathComponent("agent-catalog", isDirectory: true),
           FileManager.default.fileExists(atPath:catalog.path) {env["NEXO_AGENT_CATALOG"]=catalog.path}
        // Only an automatically inherited loopback proxy may track port changes.
        // A developer-provided proxy always takes precedence.
        let explicitHTTPS = env["HTTPS_PROXY"] != nil || env["https_proxy"] != nil
        env.removeValue(forKey:"NEXO_LOCAL_PROXY_PORT")
        // Node does not automatically inherit macOS network preferences.
        if let proxy=CFNetworkCopySystemProxySettings()?.takeRetainedValue() as? [String:Any] {
            for (scheme,flag,hostKey,portKey) in [("HTTPS","HTTPSEnable","HTTPSProxy","HTTPSPort"),("HTTP","HTTPEnable","HTTPProxy","HTTPPort")] {
                if env[scheme+"_PROXY"]==nil,env[scheme.lowercased()+"_proxy"]==nil,(proxy[flag] as? NSNumber)?.boolValue==true,let host=proxy[hostKey] as? String,let port=proxy[portKey] as? NSNumber,!host.isEmpty {
                    var url=URLComponents();url.scheme="http";url.host=host;url.port=port.intValue;env[scheme+"_PROXY"]=url.string
                }
            }
            if env["HTTPS_PROXY"] != nil || env["HTTP_PROXY"] != nil {env["NODE_USE_ENV_PROXY"]="1";if env["NO_PROXY"]==nil {env["NO_PROXY"]="localhost,127.0.0.1,::1"}}
        }
        if !explicitHTTPS, serverScript == "shared/server.cjs",
           let raw=env["HTTPS_PROXY"], let url=URL(string:raw), url.host=="127.0.0.1",
           let port=url.port, (1...65535).contains(port) {
            followsLocalProxy = true
            env["NEXO_LOCAL_PROXY_PORT"] = String(port)
        }
        if let origin = Bundle.main.object(forInfoDictionaryKey:"NexoManagedGatewayURL") as? String {
            env["NEXO_MANAGED_GATEWAY_URL"] = origin
        }
        if let supported = Bundle.main.object(forInfoDictionaryKey: "CFBundleLocalizations") as? [String] {
            env["NEXO_INITIAL_UI_LANGUAGE"] = Bundle.preferredLocalizations(from: supported, forPreferences: Locale.preferredLanguages).first
        }
        process.environment = env
        process.environment?["NEXO_NATIVE_UI"]="1"
        process.standardInput = child.input; process.standardOutput = child.output; process.standardError = child.errors
        // A core that exits between enqueueing and writing must return EPIPE,
        // rather than deliver SIGPIPE to the native app.
        _ = fcntl(child.input.fileHandleForWriting.fileDescriptor,F_SETNOSIGPIPE,1)
        child.output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty else {return}
            self?.receive(data)
        }
        // Drain without persisting raw stderr, which may include private paths.
        child.errors.fileHandleForReading.readabilityHandler = { handle in _ = handle.availableData }
        process.terminationHandler = { [weak self] _ in DispatchQueue.main.async { guard let self,!self.stopped else{return};self.failAll(CoreBridgeError.stopped);self.onDisconnect?(CoreBridgeError.stopped.localizedDescription) } }
        try process.run()
    }
    private func receive(_ data:Data) {
        lock.lock()
        var lines:[Data] = [], remaining=data[...]
        var exceeded=false
        // Scan only new bytes. Rescanning an unfinished line on every pipe read
        // makes a large response quadratic and can leave even timeout UI stuck.
        while let i=remaining.firstIndex(of:10) {
            if buffer.count+remaining.distance(from:remaining.startIndex,to:i)>32*1024*1024 {exceeded=true;break}
            buffer.append(remaining[..<i]);lines.append(buffer);buffer=Data()
            remaining=remaining[remaining.index(after:i)...]
        }
        if !exceeded {
            if buffer.count+remaining.count>32*1024*1024 {exceeded=true}
            else {buffer.append(remaining)}
        }
        if exceeded {buffer.removeAll()}
        lock.unlock()
        if exceeded {DispatchQueue.main.async{[weak self] in self?.failAll(CoreBridgeError.responseBudget);self?.stop()};return}
        for line in lines {
            guard let obj = try? JSONSerialization.jsonObject(with:line) as? [String:Any] else {continue}
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.stopped else {return}
                if let id=obj["id"] as? String,let request=self.pending.removeValue(forKey:id) {
                    request.deadline?.cancel()
                    if let error=obj["error"] as? String {request.continuation.resume(throwing:NSError(domain:"VoltFigure",code:2,userInfo:[NSLocalizedDescriptionKey:error]))}
                    else {request.continuation.resume(returning:obj["result"] as? [String:Any] ?? ["value":obj["result"] ?? NSNull()])}
                } else if let event=obj["event"] as? String {self.onEvent?(event,event == "host" ? obj : obj["data"] as? [String:Any] ?? [:])}
            }
        }
    }
    @MainActor func call(_ method:String,_ params:[String:Any] = [:],timeout:TimeInterval? = nil) async throws -> [String:Any] {
        try Task.checkCancellation()
        guard !stopped, child.process.isRunning else {throw CoreBridgeError.stopped}
        let id=UUID().uuidString
        let result: [String:Any] = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                var deadline: DispatchWorkItem?
                if method=="bootstrap" && !bootstrapped {
                    deadline=DispatchWorkItem { [weak self] in
                        guard let self, self.pending[id] != nil else {return}
                        self.failAll(CoreBridgeError.startupTimedOut);self.stop()
                    }
                } else if timeout != nil {
                    deadline=DispatchWorkItem { [weak self] in self?.finish(id,error:CoreBridgeError.requestTimedOut) }
                }
                pending[id]=Pending(continuation:continuation,deadline:deadline)
                if let deadline {DispatchQueue.main.asyncAfter(deadline:.now()+(method=="bootstrap" && !bootstrapped ? startupTimeout : timeout ?? startupTimeout),execute:deadline)}
                var request:[String:Any] = ["id":id,"method":method,"params":params]
                if followsLocalProxy, method=="chat" || method=="settingsTest" || method.hasPrefix("chatGPT"),
                   let proxy=CFNetworkCopySystemProxySettings()?.takeRetainedValue() as? [String:Any],
                   (proxy["HTTPSEnable"] as? NSNumber)?.boolValue == true,
                   proxy["HTTPSProxy"] as? String == "127.0.0.1",
                   let port=(proxy["HTTPSPort"] as? NSNumber)?.intValue, (1...65535).contains(port) {
                    request["localProxyPort"] = port
                }
                do {try write(request,requestID:id)}
                catch {finish(id,error:error)}
            }
        } onCancel: { [weak self] in
            DispatchQueue.main.async { self?.finish(id,error:CancellationError()) }
        }
        if method=="bootstrap" {bootstrapped=true}
        return result
    }
    func reply(_ id:String,_ result:Any) {try? write(["method":"host.reply","params":["requestId":id,"result":result]])}
    private func write(_ object:[String:Any], requestID: String? = nil) throws {
        var data = try JSONSerialization.data(withJSONObject:object,options:.withoutEscapingSlashes)
        // Match the clipboard-only allowance in shared/server.cjs. The
        // image importer separately validates the decoded size and format.
        let limit = object.string("method")=="importChatImage" ? 24*1024*1024 : 2*1024*1024
        guard data.count<=limit else {throw CoreBridgeError.requestBudget}
        data.append(10)
        let input=child.input.fileHandleForWriting
        child.writer.async { [weak self, data] in
            do {try input.write(contentsOf:data)}
            catch {DispatchQueue.main.async { if let requestID {self?.finish(requestID,error:error)} }}
        }
    }
    private func finish(_ id:String,error:Error) {
        guard let request=pending.removeValue(forKey:id) else {return}
        request.deadline?.cancel();request.continuation.resume(throwing:error)
    }
    private func failAll(_ error:Error) {
        let callbacks=pending;pending.removeAll()
        for request in callbacks.values {request.deadline?.cancel();request.continuation.resume(throwing:error)}
    }
    func stop(waitForExit: Bool = false) { stopped=true;onEvent=nil;onDisconnect=nil;failAll(CoreBridgeError.stopped);child.stop(waitForExit:waitForExit) }
}

extension Dictionary where Key == String, Value == Any {
    func string(_ key:String,_ fallback:String="")->String {self[key] as? String ?? fallback}
    func objects(_ key:String)->[[String:Any]] {self[key] as? [[String:Any]] ?? []}
    func object(_ key:String)->[String:Any] {self[key] as? [String:Any] ?? [:]}
    func double(_ key:String,_ fallback:Double=0)->Double {(self[key] as? NSNumber)?.doubleValue ?? fallback}
    func int(_ key:String)->Int {(self[key] as? NSNumber)?.intValue ?? 0}
}
struct Entry:Identifiable {
    var raw:[String:Any]
    var id:String {raw.string("id")}
    var title:String {raw.string("title","未命名")}
    var kind:String {raw.string("kind")}
    var detail:String {raw.string("detail")}
}
