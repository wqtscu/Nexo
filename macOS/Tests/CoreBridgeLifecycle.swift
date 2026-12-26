import Foundation
import Darwin

@main struct CoreBridgeLifecycle {
    static let fm=FileManager.default
    static let project=URL(fileURLWithPath:fm.currentDirectoryPath)
    static let version=(try! JSONSerialization.jsonObject(with:Data(contentsOf:project.appendingPathComponent("package.json"))) as! [String:Any]).string("version")
    static var checks:[[String:Any]]=[]
    static func require(_ value:Bool,_ message:String) throws {if !value {throw NSError(domain:"BridgeTest",code:1,userInfo:[NSLocalizedDescriptionKey:message])}}
    static func pause(_ seconds:Double) async {try? await Task.sleep(nanoseconds:UInt64(seconds*1_000_000_000))}
    static func fixture(_ mode:String) throws -> URL {
        let root=project.appendingPathComponent("build/v\(version)/startup-tests/\(mode)-\(UUID().uuidString)")
        try fm.createDirectory(at:root.appendingPathComponent("shared"),withIntermediateDirectories:true)
        try fm.createDirectory(at:root.appendingPathComponent("runtime/node/bin"),withIntermediateDirectories:true)
        let node=["/opt/homebrew/bin/node","/usr/local/bin/node"].first{fm.isExecutableFile(atPath:$0)}!
        try fm.createSymbolicLink(atPath:root.appendingPathComponent("runtime/node/bin/node").path,withDestinationPath:node)
        let script="""
        const fs=require('fs'),readline=require('readline');
        fs.writeFileSync('child.pid',String(process.pid));
        const mode='\(mode)';
        if(mode==='blocked'||mode==='backpressure') {
          process.on('SIGTERM',()=>{});
          setInterval(()=>{},1000);
        } else {
          const lines=readline.createInterface({input:process.stdin});
          lines.on('line',line=>{
            const q=JSON.parse(line);
            if(q.method==='crash')return process.exit(9);
            if(q.method==='hang')return;
            if(q.method==='overflow'){process.stdout.write('x'.repeat(33*1024*1024));return;}
            if(q.method==='failure'){process.stdout.write(JSON.stringify({id:q.id,error:'fixture failure'})+'\\n');return;}
            if(q.method==='stderr'){process.stderr.write('x'.repeat(1024*1024));}
            const reply=JSON.stringify({id:q.id,result:{ok:true,method:q.method,base64Length:q.params?.base64?.length}})+'\\n';
            // Check framing across multiple read callbacks.
            process.stdout.write(reply.slice(0,3));setTimeout(()=>process.stdout.write(reply.slice(3)),4);
          });
        }
        """
        try script.write(to:root.appendingPathComponent("shared/server.cjs"),atomically:true,encoding:.utf8)
        return root
    }
    static func pid(_ root:URL) async throws -> Int32 {
        for _ in 0..<100 {if let text=try? String(contentsOf:root.appendingPathComponent("child.pid")),let pid=Int32(text){return pid};await pause(0.02)}
        throw NSError(domain:"BridgeTest",code:2,userInfo:[NSLocalizedDescriptionKey:"fixture did not start"])
    }
    static func gone(_ pid:Int32) async -> Bool {
        for _ in 0..<120 {if kill(pid,0) != 0 && errno==ESRCH{return true};await pause(0.02)}
        return false
    }
    @MainActor static func run(_ name:String,_ operation:() async throws -> Void) async throws {
        try await operation();checks.append(["name":name,"passed":true]);print("PASS \(name)")
    }
    @MainActor static func main() async throws {
        try await run("bootstrap framing, stderr draining, and RPC errors") {
            let root=try fixture("normal"),bridge=try CoreBridge(root:root);defer{bridge.stop()}
            let data=try await bridge.call("bootstrap");try require(data["ok"] as? Bool==true,"missing result")
            _=try await bridge.call("stderr")
            do {_=try await bridge.call("failure");throw NSError(domain:"UnexpectedSuccess",code:1)}catch {try require(error.localizedDescription=="fixture failure","RPC error lost")}
        }
        try await run("cancellation releases pending awaiter and core remains usable") {
            let root=try fixture("cancel"),bridge=try CoreBridge(root:root);defer{bridge.stop()}
            _=try await bridge.call("bootstrap")
            let task=Task {try await bridge.call("hang")};await pause(0.05);task.cancel()
            do {_=try await task.value;throw NSError(domain:"UnexpectedSuccess",code:1)}catch {try require(error is CancellationError,"cancellation lost")}
            _=try await bridge.call("probe")
        }
        try await run("read timeout releases only its request and preserves the connected core") {
            let root=try fixture("read-timeout"),bridge=try CoreBridge(root:root);defer{bridge.stop()}
            _=try await bridge.call("bootstrap")
            do {_=try await bridge.call("hang",timeout:0.05);throw NSError(domain:"UnexpectedSuccess",code:1)}catch {guard case CoreBridgeError.requestTimedOut=error else {throw error}}
            _=try await bridge.call("probe")
        }
        try await run("request budget rejection preserves connected core") {
            let root=try fixture("budget"),bridge=try CoreBridge(root:root);defer{bridge.stop()}
            _=try await bridge.call("bootstrap")
            do {_=try await bridge.call("large",["text":String(repeating:"x",count:2*1024*1024)]);throw NSError(domain:"UnexpectedSuccess",code:1)}catch {guard case CoreBridgeError.requestBudget=error else {throw error}}
            _=try await bridge.call("probe")
        }
        try await run("clipboard-only budget carries the full encoding of a 12 MiB image") {
            let root=try fixture("clipboard-budget"),bridge=try CoreBridge(root:root);defer{bridge.stop()}
            _=try await bridge.call("bootstrap")
            let size=16*1024*1024,base64=String(repeating:"/",count:size)
            let result=try await bridge.call("importChatImage",["base64":base64],timeout:10)
            try require(result.int("base64Length")==size,"image payload did not reach the core intact")
        }
        try await run("child exit rejects pending and subsequent requests") {
            let root=try fixture("crash"),bridge=try CoreBridge(root:root);defer{bridge.stop()}
            _=try await bridge.call("bootstrap")
            for method in ["crash","probe"] {do {_=try await bridge.call(method);throw NSError(domain:"UnexpectedSuccess",code:1)}catch {guard case CoreBridgeError.stopped=error else {throw error}}}
        }
        try await run("stop is idempotent, releases pending, and reaps child") {
            let root=try fixture("stop"),bridge=try CoreBridge(root:root)
            _=try await bridge.call("bootstrap");let childPID=try await pid(root)
            let task=Task {try await bridge.call("hang")};await pause(0.05);bridge.stop();bridge.stop()
            do {_=try await task.value;throw NSError(domain:"UnexpectedSuccess",code:1)}catch {guard case CoreBridgeError.stopped=error else {throw error}}
            let removed=await gone(childPID);try require(removed,"child survived stop")
        }
        for mode in ["blocked","backpressure"] {
            try await run("\(mode) startup times out without blocking main actor and reaps SIGTERM-ignoring child") {
                let root=try fixture(mode),bridge=try CoreBridge(root:root,startupTimeout:0.25,shutdownGrace:0.1);defer{bridge.stop()}
                let childPID=try await pid(root),begin=Date()
                let params:[String:Any]=mode=="backpressure" ? ["text":String(repeating:"x",count:1024*1024)] : [:]
                do {_=try await bridge.call("bootstrap",params);throw NSError(domain:"UnexpectedSuccess",code:1)}catch {guard case CoreBridgeError.startupTimedOut=error else {throw error}}
                try require(Date().timeIntervalSince(begin)<1.5,"startup/main actor blocked")
                let removed=await gone(childPID);try require(removed,"child survived escalation")
            }
        }
        try await run("application termination waits within budget and reaps a blocked child") {
            let root=try fixture("blocked"),bridge=try CoreBridge(root:root,shutdownGrace:0.1)
            let childPID=try await pid(root),begin=Date()
            bridge.stop(waitForExit:true)
            try require(Date().timeIntervalSince(begin)<0.6,"termination wait exceeded budget")
            let removed=await gone(childPID);try require(removed,"termination left child running")
        }
        try await run("response overflow rejects pending and terminates child") {
            let root=try fixture("overflow"),bridge=try CoreBridge(root:root,shutdownGrace:0.1);defer{bridge.stop()}
            _=try await bridge.call("bootstrap");let childPID=try await pid(root)
            do {_=try await bridge.call("overflow");throw NSError(domain:"UnexpectedSuccess",code:1)}catch {guard case CoreBridgeError.responseBudget=error else {throw error}}
            let removed=await gone(childPID);try require(removed,"overflow child survived")
        }
        let report:[String:Any]=["version":version,"checks":checks,"passed":checks.count,"fixture":"isolated synthetic JSON Lines Node child","privateDataRead":false,"GUIValidated":false,"actualTCCValidated":false]
        try JSONSerialization.data(withJSONObject:report,options:[.prettyPrinted,.sortedKeys]).write(to:project.appendingPathComponent("outputs/v\(version)/bridge-lifecycle.json"))
    }
}
