import SwiftUI

@MainActor final class ResearchRecordResultsModel: ObservableObject {
  @Published var resources: [Entry] = []
  @Published var issue = ""
  private var generation = UUID()
  private var projectID = ""
  private var recordID = ""
  @Published private(set) var loaded = false

  func resourceID(forReceipt receipt: String?, projectID: String, recordID: String) -> String? {
    guard loaded, self.projectID==projectID, self.recordID==recordID,
          let receipt, !receipt.isEmpty else {return nil}
    let matches=resources.filter { entry in
      let source=entry.raw.object("source")
      return !entry.id.isEmpty && entry.kind=="result" && entry.raw.string("projectId")==projectID &&
        source.string("agentReceipt")==receipt && source.objects("recordRefs").contains { $0.string("id")==recordID }
    }
    return matches.count==1 ? matches[0].id : nil
  }

  func load(projectID: String, recordID: String,
            request: () async throws -> [String:Any]) async {
    let token=UUID()
    generation=token
    if self.projectID != projectID || self.recordID != recordID {resources=[]}
    self.projectID=projectID
    self.recordID=recordID
    loaded=false
    issue=""
    do {
      let response=try await request()
      guard generation==token,!Task.isCancelled else{return}
      resources=response.objects("resources").map{Entry(raw:$0)}
      loaded=true
    } catch is CancellationError {
      // SwiftUI cancels the old task on a record revision/navigation change.
      // This is normal refresh control flow, not a failed experiment or save.
    } catch {
      guard generation==token,!Task.isCancelled else{return}
      issue=error.localizedDescription
    }
  }
}
