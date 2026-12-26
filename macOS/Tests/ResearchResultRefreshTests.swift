import AppKit
import SwiftUI

@main struct ResearchResultRefreshTests {
  @MainActor static func main() async {
    var failures=0
    func check(_ condition:Bool,_ name:String){print("\(condition ? "PASS":"FAIL") \(name)");if !condition{failures+=1}}
    func response(_ id:String)->[String:Any]{["resources":[["id":id,"title":id]]]}
    let model=ResearchRecordResultsModel()
    await model.load(projectID:"p",recordID:"a"){response("first")}
    await model.load(projectID:"p",recordID:"a"){throw CancellationError()}
    check(model.issue.isEmpty && model.resources.first?.id=="first","revision cancellation is quiet and keeps the existing results")
    var pending:CheckedContinuation<[String:Any],Error>?
    let old=Task{await model.load(projectID:"p",recordID:"a"){try await withCheckedThrowingContinuation{pending=$0}}}
    while pending==nil{await Task.yield()}
    await model.load(projectID:"p",recordID:"a"){response("latest")}
    pending?.resume(returning:response("stale"));await old.value
    check(model.resources.first?.id=="latest","late result response cannot replace a newer revision refresh")
    pending=nil
    let switched=Task{await model.load(projectID:"q",recordID:"b"){try await withCheckedThrowingContinuation{pending=$0}}}
    while pending==nil{await Task.yield()}
    check(model.resources.isEmpty,"changing project or record clears old result cards immediately")
    switched.cancel();pending?.resume(returning:response("cancelled"));await switched.value
    check(model.issue.isEmpty && model.resources.isEmpty,"noncooperative cancelled response cannot repaint the current record")
    await model.load(projectID:"q",recordID:"b"){throw NSError(domain:"Synthetic",code:1,userInfo:[NSLocalizedDescriptionKey:"Fixture failure"])}
    check(model.issue=="Fixture failure","real result failures remain visible")
    await model.load(projectID:"q",recordID:"b"){response("recovered")}
    check(model.issue.isEmpty && model.resources.first?.id=="recovered","successful retry clears the previous error")
    func run(_ id:String,_ receipt:String,project:String="p",record:String="a",kind:String="result")->[String:Any] {
      ["id":id,"title":"Same Agent","projectId":project,"kind":kind,
       "source":["agentReceipt":receipt,"recordRefs":[["id":record,"revision":4]]]]
    }
    let first="abcd1234-first", second="abcd1234-second"
    let snapshots=[run("old",first),run("new",second),run("other-record",second,record:"z"),
                   run("other-project",second,project:"q"),run("figure",second,kind:"figure")]
    await model.load(projectID:"p",recordID:"a"){["resources":snapshots]}
    check(model.resourceID(forReceipt:second,projectID:"p",recordID:"a")=="new" &&
          model.resourceID(forReceipt:first,projectID:"p",recordID:"a")=="old",
          "two runs of the same Agent with identical receipt prefixes focus their own archived result")
    check(["","abcd1234","missing"].allSatisfy{model.resourceID(forReceipt:$0,projectID:"p",recordID:"a")==nil} &&
          model.resourceID(forReceipt:nil,projectID:"p",recordID:"a")==nil &&
          model.resourceID(forReceipt:second,projectID:"p",recordID:"z")==nil,
          "missing, partial and wrong-record receipts do not highlight an unrelated run")
    await model.load(projectID:"p",recordID:"a"){["resources":snapshots+[run("duplicate",second)]]}
    check(model.loaded && model.resourceID(forReceipt:second,projectID:"p",recordID:"a")==nil,
          "ambiguous historical receipts produce the unavailable state")
    await model.load(projectID:"p",recordID:"a"){throw NSError(domain:"Synthetic",code:2)}
    check(!model.loaded && !model.issue.isEmpty,"RPC failures remain distinguishable from a missing archived run")
    if failures>0{exit(1)}
  }
}
