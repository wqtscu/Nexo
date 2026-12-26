import Foundation

@main struct NotebookWorkflowTests {
  static func main() {
    var failed=0
    func check(_ condition:Bool,_ name:String){print("\(condition ? "PASS":"FAIL") \(name)");if !condition{failed+=1}}
    let name=NotebookWorkflow.draftTitle(kind:"entry",date:"2026-11-10",existing:[])
    check(NotebookWorkflow.observationExcerpt(["captureText":"Observation\nNext step","notes":"Older text"])=="Observation","list previews the original observation")
    check(NotebookWorkflow.observationExcerpt(["captureText":"  ","notes":"Older text"])=="Older text","legacy notes remain visible")
    check(name=="2026-11-10 · 实验记录","quick creation has a usable local-date title")
    check(NotebookWorkflow.draftTitle(kind:"entry",date:"2026-11-10",existing:[name,name+" (2)"])==name+" (3)","repeated quick creation avoids duplicate default names")
    check(NotebookWorkflow.draftTitle(kind:"protocol",date:"2026-11-10",existing:[]).contains("方案"),"procedure draft remains distinct from experiment")
    check(NotebookEntryTemplate.blank.notes.isEmpty,"blank entry stays freeform")
    check(NotebookEntryTemplate.allCases.count==4 && NotebookEntryTemplate.analysis.notes.contains("待验证假设"),"optional structures separate observations from hypotheses")
    let paper:[String:Any]=["kind":"literature","projectId":"papers","documentId":"paper-a","title":"Paper"]
    var passage=paper;passage["page"]=2;passage["excerpt"]="Exact passage";passage["id"]="evidence:verified"
    var otherPassage=passage;otherPassage["excerpt"]="Another passage"
    var verified=paper;verified["id"]="evidence:document";verified["page"]=1;verified["sha256"]="original-sha";verified["indexRevision"]="index-v1"
    check(NotebookWorkflow.linkKey(paper)==NotebookWorkflow.linkKey(verified),"host-verified document reference resolves raw picker selection")
    check(NotebookWorkflow.mergeLinks([verified,passage],[paper,otherPassage]).count==3,"duplicate document selection keeps distinct page excerpts")
    check(NotebookWorkflow.mergeLinks([verified],[paper])[0]["sha256"] as? String == "original-sha","deduplication preserves frozen original evidence version")
    let data:[String:Any]=["kind":"data","chatId":"chat-a","id":"data-a","title":"Dataset"]
    var projectData=data;projectData["resourceId"]="resource-a"
    check(NotebookWorkflow.linkKey(data)==NotebookWorkflow.linkKey(projectData),"project and chat representations of same data deduplicate")
    let figure:[String:Any]=["kind":"figure","chatId":"chat-a","id":"plot","artifactId":"v1"]
    var newer=figure;newer["artifactId"]="v2"
    check(NotebookWorkflow.mergeLinks([figure],[newer]).count==2,"different figure versions stay separate")
    var basket=NotebookLinkSelection();basket.set(data,selected:true);basket.set(paper,selected:true);basket.set(projectData,selected:true)
    check(basket.items.count==2 && basket.contains(paper),"switching data/literature sources preserves selected items without duplicates")
    basket.set(paper,selected:false)
    check(basket.items.count==1 && basket.contains(data),"removing one selection preserves other sources")
    basket.clear();check(basket.items.isEmpty,"cancel/clear discards only the temporary selection")
    var secondSnapshot=projectData;secondSnapshot["resourceId"]="resource-b"
    check(NotebookWorkflow.mergeLinks([projectData,secondSnapshot],[paper]).count==3,"adding a paper preserves distinct existing snapshots of the same data source")
    check(NotebookWorkflow.mergeLinks([projectData],[secondSnapshot]).count==2,"explicitly selected historical snapshot is not collapsed into another version")
    check(NotebookWorkflow.mergeLinks([projectData,projectData],[paper]).count==3,"adding links never rewrites the existing association list")
    basket.set(projectData,selected:true);basket.set(secondSnapshot,selected:true);basket.set(projectData,selected:false)
    check(basket.items.count==1 && basket.items[0]["resourceId"] as? String == "resource-b","basket removal preserves another immutable snapshot")
    let separatorA:[String:Any]=["kind":"data","chatId":"a|b","id":"c"],separatorB:[String:Any]=["kind":"data","chatId":"a","id":"b|c"]
    check(NotebookWorkflow.linkKey(separatorA) != NotebookWorkflow.linkKey(separatorB),"reference keys cannot collide through separators")
    let recordID = "r\n\"quoted\""
    let task=CodexHandoffTask(projectID:"project-one",recordID:recordID,revision:7,title:"private title")
    check(task.matchesScope(kind:"project",id:"project-one"),"task matches its authorized project")
    check(!task.matchesScope(kind:"collection",id:"project-one") && !task.matchesScope(kind:"project",id:"other"),"task refuses reused identifiers and other projects")
    let prompt=(try? task.prompt()) ?? ""
    let reference=prompt.split(separator:"\n").first{$0.hasPrefix("{")} ?? ""
    let target=(try? JSONSerialization.jsonObject(with:Data(reference.utf8))) as? [String:Any]
    check(target?["record_id"] as? String == recordID && target?["revision"] as? Int == 7 &&
          target?["project_id"] as? String == "project-one","record locator round trips quoted identifiers and pins the saved revision")
    check(!prompt.contains("private title") && prompt.contains("read_record") && prompt.contains("save_record_draft"),
          "the task carries the tool instructions and locator without descriptive record content")
    let fingerprint = String(repeating: "ef", count: 32)
    let dataset = CodexHandoffTask(projectID:"project-one",datasetID:"dataset-one",revision:2,sha256:fingerprint,title:"private CSV filename")
    let dataPrompt = (try? dataset?.prompt()) ?? ""
    let locator = dataPrompt.split(separator:"\n").first { $0.hasPrefix("{") } ?? ""
    let pinned = (try? JSONSerialization.jsonObject(with:Data(locator.utf8))) as? [String:Any]
    check(pinned?.count==4 && pinned?["dataset_id"] as? String=="dataset-one" && pinned?["revision"] as? Int==2 &&
          pinned?["project_id"] as? String=="project-one" && pinned?["sha256"] as? String==fingerprint,
          "the dataset task contains only the scope and exact persisted source version")
    check(!dataPrompt.contains("private CSV filename") && dataPrompt.contains("summarize_dataset") &&
          dataPrompt.contains("sources.datasets"),"dataset review delegates calculation to the native engine and preserves provenance")
    let lastPage = CodexHandoffTask(projectID:"project-one",datasetID:"dataset-one",revision:2,
                                   sha256:fingerprint,title:"private CSV filename",visibleRows:40..<47)
    let startingPrompt = (try? lastPage?.prompt()) ?? ""
    check(startingPrompt.contains("第 41–47 行") && startingPrompt.contains("offset=40 和 limit=7") &&
          startingPrompt.contains(locator) && !startingPrompt.contains("private CSV filename"),
          "the viewed row range is shared as a starting point without replacing the pinned locator")
    check(CodexHandoffTask(projectID:"project-one",datasetID:"dataset-one",revision:2,
          sha256:"/Users/private/table.csv",title:"Bad") == nil,"missing or invalid fingerprints cannot create a dataset task")
    let first = CodexHandoffTask.Paper(id: "paper-one", indexRevision: "r-one", title: "Local title one")
    let second = CodexHandoffTask.Paper(id: "paper-two", indexRevision: "r-two", title: "Local title two")
    let pair = CodexHandoffTask(collectionID: "papers", first: first, second: second, relationship: .shared)
    let paperPrompt = (try? pair?.prompt()) ?? ""
    let paperLocator = paperPrompt.split(separator: "\n").first { $0.hasPrefix("{") } ?? ""
    let papers = (try? JSONSerialization.jsonObject(with: Data(paperLocator.utf8))) as? [String: Any]
    check(papers?["collection_id"] as? String == "papers" && papers?["mode"] as? String == "shared" &&
          papers?["first"] as? [String: String] == first.locator && papers?["second"] as? [String: String] == second.locator,
          "the relation task pins both selected papers and the graph mode")
    check(!paperPrompt.contains(first.title) && !paperPrompt.contains(second.title) && paperPrompt.contains("read_paper_relation"),
          "paper task shares only the locator and structured workflow")
    check(pair?.matchesScope(kind: "collection", id: "papers") == true &&
          pair?.matchesScope(kind: "project", id: "project", collectionIDs: ["papers"]) == true &&
          pair?.matchesScope(kind: "project", id: "papers") == false &&
          pair?.matchesScope(kind: "collection", id: "other", collectionIDs: ["papers"]) == false,
          "a literature task can reuse a project connection only when it is linked")
    let metadataOnly = CodexHandoffTask.Paper(id: "meta", indexRevision: "", title: "Bibliography")
    check(CodexHandoffTask(collectionID: "papers", first: first, second: metadataOnly, relationship: .direct) != nil &&
          CodexHandoffTask(collectionID: "papers", first: first, second: metadataOnly, relationship: .shared) == nil,
          "only direct citations can target papers without an indexed PDF")
    if failed>0{exit(1)}
  }
}
