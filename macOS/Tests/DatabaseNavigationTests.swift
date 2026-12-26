import Foundation

@main struct DatabaseNavigationTests {
    @MainActor static func main() async throws {
        var failures=0
        func check(_ value:Bool,_ label:String){print("\(value ? "PASS":"FAIL") \(label)");if !value{failures+=1}}
        let request=DatabaseNavigationRequest(projectID:"project-a",datasetID:"data-b")
        check(try request.resolve(projectID:"project-a",datasetIDs:["data-a","data-b"])=="data-b","exact linked dataset selected, not first dataset")
        do {_ = try request.resolve(projectID:"project-b",datasetIDs:["data-b"]);check(false,"cross-project rejected")}catch{check(true,"cross-project rejected")}
        do {_ = try request.resolve(projectID:"project-a",datasetIDs:["data-a"]);check(false,"missing target rejected")}catch{check(error.localizedDescription.contains("未自动选择"),"missing target produces explicit error, no fallback")}
        let m=WorkspaceModel();m.selectedID="existing-chat";m.workspace=["id":"existing-chat","title":"Unchanged"]
        m.notebook.projectID="project-a";m.showSection(.notebook)
        var calls:[String]=[]
        m.notebook.call={method,_ in calls.append(method);throw NSError(domain:"Test",code:1,userInfo:[NSLocalizedDescriptionKey:"Synthetic save rejection"])}
        try await m.openResearchDataset(projectID:"project-a",datasetID:"data-b")
        check(m.databaseNavigationRequest?.datasetID=="data-b" && m.databaseNavigationRequest?.projectID=="project-a","navigation includes exact project and dataset")
        check(m.showingDatabase && !m.showingNotebook && !m.showingLiterature,"database destination opened")
        check(m.selectedID=="existing-chat" && m.workspace.string("title")=="Unchanged" && calls.isEmpty,"navigation leaves chat/session untouched without RPC")
        let previous=m.databaseNavigationRequest
        do {try await m.openResearchDataset(projectID:"project-b",datasetID:"data-b");check(false,"stale source blocked")}catch{check(m.databaseNavigationRequest==previous,"stale source cannot replace navigation")}
        m.databaseNavigationRequest=nil;m.showSection(.notebook)
        m.notebook.selectedID="record-a";m.notebook.payload=["name":"Unsaved"];m.notebook.dirty=true
        do {try await m.openResearchDataset(projectID:"project-a",datasetID:"data-b");check(false,"save failure blocked")}catch{check(m.databaseNavigationRequest==nil && m.showingNotebook && !m.showingDatabase,"failed save preserves editor and prevents navigation")}
        check(calls==["notebookSave"],"save guard invokes no canvas or session API")
        let source=try String(contentsOfFile:"macOS/Sources/Notebook/NotebookView.swift",encoding:.utf8)
        let resources=source.components(separatedBy:"private var databaseResourceLinks:")[1].components(separatedBy:"private var draftEvidenceRows:")[0]
        check(resources.contains("openResearchDataset") && !resources.contains("labOpenCanvas") && !resources.contains("m.apply"),"linked source button routes database, never chat canvas")

        let hash=String(repeating:"a",count:64)
        let table:[String:Any]=["id":"data-a","revision":1,"sha256":hash]
        let key=DatasetArchiveKey(projectID:"project-a",metadata:table)!
        let position=DatabaseBrowsingPosition(archive:key,offset:40,query:"impedance",filter:.unlinked,tab:"data")
        check(position.offset(in:key,rowCount:47)==40,"current fingerprint restores the exact last page")
        let updated=DatasetArchiveKey(projectID:"project-a",metadata:table.merging(["revision":2]){_,new in new})!
        let foreign=DatasetArchiveKey(projectID:"project-b",metadata:table)!
        check(position.offset(in:updated,rowCount:47)==0 && position.offset(in:foreign,rowCount:47)==0 &&
              position.offset(in:key,rowCount:40)==0,"invalid, changed or foreign pages resolve to the first page")

        let review=WorkspaceModel();let notebook=review.notebook
        notebook.projectID="project-a";review.showSection(.database)
        let row:[String:Any]=["id":"draft-b","project_id":"project-b","kind":"experiment","revision":1,"state":"draft",
                             "payload":["name":"Synthetic review","notes":"Initial","draftSource":"codex"]]
        var failSave=true
        var saved:[String:Any]=[:]
        notebook.call={method,args in
            if method=="notebookState"{return ["records":args.string("project_id")=="project-b" ? [row]:[]]}
            if method=="notebookSave" {
                if failSave {throw NSError(domain:"Test",code:1,userInfo:[NSLocalizedDescriptionKey:"Could not save synthetic edit"])}
                saved=args
                return ["id":"draft-b","revision":2,"payload":args.object("payload")]
            }
            throw NSError(domain:"Test",code:2,userInfo:[NSLocalizedDescriptionKey:"Unexpected review API"])
        }
        review.event("studio:notebook-updated",["projectId":"project-b","recordId":"draft-b"])
        review.reviewCodexDraft(from:.database(position))
        await waitForNotebook(notebook)
        check(review.showingNotebook && notebook.projectID=="project-b" && notebook.selectedID=="draft-b" &&
              review.researchReturn == .database(position),"reviewing a receipt in another project retains the database origin")
        notebook.edit("notes","Edited while reviewing")
        review.returnToResearchLocation()
        await waitForNotebook(notebook)
        check(review.showingNotebook && review.researchReturn == .database(position) && review.databaseNavigationRequest==nil &&
              notebook.dirty && !notebook.issue.isEmpty,"a failed save leaves review and origin in place for retry")
        failSave=false
        review.returnToResearchLocation()
        await waitForNotebook(notebook)
        check(saved.string("project_id")=="project-b" && saved.object("payload").string("notes")=="Edited while reviewing",
              "return commits the edited record in its own project before switching")
        check(review.showingDatabase && notebook.projectID=="project-a" && review.databaseNavigationRequest?.position==position,
              "return restores the original project, dataset, filter, query and page request")
        check(review.researchReturn==nil && !review.changingResearchLocation,"return is consumed and releases navigation")

        review.event("studio:notebook-updated",["projectId":"project-b","recordId":"draft-b"])
        review.reviewCodexDraft(from:.database(position))
        await waitForNotebook(notebook)
        review.showSection(.literature)
        check(review.researchReturn==nil,"leaving review for another module discards its database return")

        let reading=WorkspaceModel.LiteratureReading(documentID:"paper-b",page:2,chunkID:"chunk-b",
                                                    indexRevision:"archived-b",query:"calibration")
        let graph=LiteratureGraphSelection(mode:"shared",focus:"paper-a",neighbor:"paper-b")
        let literature=LiteratureBrowsingPosition(collectionID:"collection-a",archived:true,folder:"Methods",
                                                  reading:reading,showsGraph:true,readingFromGraph:true,graph:graph)
        review.databaseNavigationRequest=nil
        review.event("studio:notebook-updated",["projectId":"project-b","recordId":"draft-b"])
        review.reviewCodexDraft(from:.literature(literature))
        await waitForNotebook(notebook)
        check(review.showingNotebook && !review.showingLiterature && review.researchReturn == .literature(literature),
              "review remembers the literature route and its pinned PDF")
        notebook.edit("notes","Checked physical page 2")
        failSave=true
        review.returnToResearchLocation()
        await waitForNotebook(notebook)
        check(review.showingNotebook && review.literatureNavigationRequest==nil &&
              review.researchReturn == .literature(literature) && notebook.dirty,
              "a failed literature return retains both edit and reading position")
        failSave=false
        review.returnToResearchLocation()
        await waitForNotebook(notebook)
        check(review.showingLiterature && !review.showingNotebook && !review.showingDatabase &&
              review.literatureNavigationRequest==literature && review.researchReturn==nil &&
              review.databaseNavigationRequest==nil && saved.object("payload").string("notes")=="Checked physical page 2",
              "successful retry saves before restoring the exact collection, graph and physical page")

        let linked=WorkspaceModel()
        let originRow:[String:Any]=["id":"record-origin","project_id":"project-a","kind":"experiment","revision":1,
                                    "payload":["name":"Origin record"]]
        let otherRow:[String:Any]=["id":"record-other","project_id":"project-a","kind":"experiment","revision":1,
                                   "payload":["name":"Other linked record"]]
        let record=NotebookBrowsingPosition(projectID:"project-a",recordID:"record-origin",tab:"related")
        var originalExists=true
        var linkSaveFailed=false
        linked.notebook.call={method,args in
            switch method {
            case "notebookState":
                return ["records":originalExists ? [originRow,otherRow] : [otherRow]]
            case "notebookSave":
                if linkSaveFailed {throw NSError(domain:"Test",code:1,userInfo:[NSLocalizedDescriptionKey:"Could not save linked record"])}
                return ["id":args.string("id"),"revision":2,"payload":args.object("payload")]
            default:
                throw NSError(domain:"Test",code:2,userInfo:[NSLocalizedDescriptionKey:"Unexpected link navigation API"])
            }
        }
        linked.notebook.accept(originRow)
        linked.showSection(.notebook)
        try await linked.openResearchDataset(projectID:"project-a",datasetID:key.datasetID,from:record)
        check(linked.showingDatabase && linked.researchReturn == .notebook(record) &&
              linked.databaseNavigationRequest?.datasetID==key.datasetID,"linked dataset remembers the exact record and tab")
        linked.databaseNavigationRequest=nil
        try await linked.openResearchRecord(projectID:"project-a",recordID:"record-other",from:.database(position))
        check(linked.showingNotebook && linked.notebook.selectedID=="record-other" && linked.researchReturn == .database(position),
              "opening a linked record remembers the dataset, filters and row offset")
        linked.notebook.edit("notes","Changed the linked record")
        linkSaveFailed=true
        linked.returnToResearchLocation()
        await waitForNotebook(linked.notebook)
        check(linked.showingNotebook && linked.notebook.dirty && linked.researchReturn == .database(position),
              "failed save preserves a linked record and its return")
        linkSaveFailed=false
        linked.returnToResearchLocation()
        await waitForNotebook(linked.notebook)
        check(linked.showingDatabase && linked.notebook.revision==2 && linked.databaseNavigationRequest?.position==position &&
              linked.researchReturn == .notebook(record),"return saves the clicked record and retains the prior notebook step")
        linked.databaseNavigationRequest=nil
        originalExists=false
        linked.returnToResearchLocation()
        await waitForNotebook(linked.notebook)
        check(linked.showingDatabase && linked.researchReturn == .notebook(record) &&
              linked.notebookNavigationRequest==nil && !linked.notebook.issue.isEmpty,
              "missing original record leaves the database open with an inline error")
        originalExists=true
        linked.returnToResearchLocation()
        await waitForNotebook(linked.notebook)
        check(linked.showingNotebook && linked.notebook.selectedID==record.recordID && linked.notebookNavigationRequest==record &&
              linked.researchReturn==nil,"return to the original record consumes the route and asks to reopen its related tab")
        let stale=NotebookBrowsingPosition(projectID:record.projectID,recordID:"stale-record",tab:"notes")
        do {
            try await linked.openResearchDataset(projectID:record.projectID,datasetID:key.datasetID,from:stale)
            check(false,"stale link rejected")
        } catch {
            check(linked.showingNotebook && linked.researchReturn==nil && linked.databaseNavigationRequest==nil,
                  "a stale notebook source cannot navigate or alter the route")
        }
        // A previously saved chat message only contains project/id/title under savedRecord.
        // Its existing full receipt scopes the link to this run of a multi-run Agent.
        let chat="chat-with-run",receipt="same-prefix-second-run"
        let target:[String:Any]=["projectId":"project-a","id":"record-other","title":"Other linked record"]
        linked.notebookNavigationRequest=nil
        linked.selectedID=chat
        linked.showSection(.chat)
        linked.notebook.edit("notes","Unsaved before opening a run")
        linkSaveFailed=true
        do {
            try await linked.openResearchRecord(projectID:target.string("projectId"),recordID:target.string("id"),
                                                runReceipt:receipt,from:.chat(chat))
            check(false,"blocked saved-result link")
        } catch {
            check(linked.section == .chat && linked.researchReturn==nil && linked.notebookNavigationRequest==nil &&
                  linked.notebook.dirty,"failed save leaves chat, notebook edit and result route intact")
        }
        linkSaveFailed=false
        try await linked.openResearchRecord(projectID:target.string("projectId"),recordID:target.string("id"),
                                            runReceipt:receipt,from:.chat(chat))
        let runPosition=NotebookBrowsingPosition(projectID:"project-a",recordID:"record-other",tab:"related",runReceipt:receipt)
        check(linked.showingNotebook && linked.notebookNavigationRequest==runPosition && linked.researchReturn == .chat(chat),
              "legacy savedRecord opens Related materials with the clicked full receipt and originating chat")
        linked.notebookNavigationRequest=nil
        linked.notebook.edit("notes","Unsaved after opening a run")
        linkSaveFailed=true
        linked.returnToResearchLocation()
        await waitForNotebook(linked.notebook)
        check(linked.showingNotebook && linked.notebook.dirty && linked.researchReturn == .chat(chat),
              "returning to chat after a failed save preserves notebook edits and return destination")
        linkSaveFailed=false
        linked.returnToResearchLocation()
        await waitForNotebook(linked.notebook)
        check(linked.section == .chat && linked.selectedID==chat && linked.researchReturn==nil,
              "retry saves and restores the same chat")
        try await linked.openResearchRecord(projectID:"project-a",recordID:"record-origin")
        check(linked.showingNotebook && linked.notebookNavigationRequest==nil && linked.researchReturn==nil,
              "ordinary record opens do not request a result highlight or the related-materials tab")
        try await checkChatProjectNavigation(check)
        if failures>0{exit(1)}
    }

    @MainActor private static func checkChatProjectNavigation(_ check: (Bool,String) -> Void) async throws {
        let model=WorkspaceModel(), notebook=model.notebook
        let first="project-a", linked="project-b"
        let projectList:[[String:Any]]=[
            ["id":first,"name":"Previous project","folders":[["id":"folder-a"]]],
            ["id":linked,"name":"Linked project","folders":[["id":"folder-b"]]],
        ]
        model.researchProjects=projectList.map{Entry(raw:$0)}
        model.folderProjects=model.researchProjects
        let activeChat:[String:Any]=["id":"chat-b","researchProjectId":linked,"projectRootId":"folder-a",
                                     "experimentContext":["projectId":first]]
        model.selectedID="chat-b";model.workspace=activeChat;model.draft="Unsent question"
        notebook.accept(["id":"record-a","project_id":first,"revision":1,"payload":["name":"Previous draft"]])
        notebook.payload["notes"]="Unsaved old project edit"
        notebook.dirty=true

        var savedPayload:[String:Any]=[:]
        var calls:[String]=[]
        var failSave=false
        var available=[first,linked]
        notebook.call={ (method:String,args:[String:Any]) async throws -> [String:Any] in
            let project=args.string("project_id")
            calls.append(method+" "+project)
            switch method {
            case "notebookSave":
                guard !failSave else {
                    throw NSError(domain:"Test",code:1,userInfo:[NSLocalizedDescriptionKey:"Unable to save the original record"])
                }
                savedPayload=args.object("payload")
                return ["id":args.string("id"),"revision":2,"payload":savedPayload]
            case "notebookState":
                guard available.contains(project) else {
                    throw NSError(domain:"Test",code:2,userInfo:[NSLocalizedDescriptionKey:"Linked research project was deleted"])
                }
                let payload:[String:Any]=project==first ? savedPayload : ["name":"Linked experiment"]
                let row:[String:Any]=["id":project==first ? "record-a":"record-b","kind":"experiment","project_id":project,
                                      "revision":project==first ? 2:1,"payload":payload]
                return ["projects":projectList,"records":[row]]
            default:
                throw NSError(domain:"Test",code:3,userInfo:[NSLocalizedDescriptionKey:"Unexpected navigation request"])
            }
        }

        model.openResearchDestination(.database)
        model.showSection(.literature)
        check(model.changingResearchLocation && model.section == .chat,
              "linked chat waits for the project switch without exposing the previous project or another destination")
        await waitForNotebook(notebook)
        check(model.showingDatabase && notebook.projectID==linked && notebook.records.map(\.id)==["record-b"],
              "database opens the explicitly linked project even when chat folder or old context points elsewhere")
        check(calls==["notebookSave "+first,"notebookState "+first,"notebookState "+linked] &&
              savedPayload.string("notes")=="Unsaved old project edit",
              "switching from the chat saves the outgoing record before reading the linked project")
        check(model.selectedID=="chat-b" && model.draft=="Unsent question" &&
              model.workspace.string("researchProjectId")==linked && !model.changingResearchLocation,
              "research navigation preserves the chat binding and unsent text")

        try await notebook.switchProject(first)
        calls=[]
        model.openResearchDestination(.notebook)
        check(model.showingNotebook && notebook.projectID==first && calls.isEmpty,
              "switching between research tabs respects a project manually selected there")

        model.showSection(.chat)
        model.workspace=["id":"folder-chat","projectRootId":"folder-b","researchProjectId":""]
        model.openResearchDestination(.notebook)
        await waitForNotebook(notebook)
        check(model.showingNotebook && notebook.projectID==linked && calls==["notebookState "+linked] &&
              model.workspace.string("researchProjectId").isEmpty,
              "a folder-linked chat opens the notebook without rebinding the chat")
        check(model.researchProjectForChat(["researchProjectId":"","experimentContext":["projectId":first]])==first &&
              model.researchProjectForChat(["researchProjectId":"","labRecords":["project_id":linked]])==linked,
              "older experiment and lab record references resolve when the stored explicit link is blank")

        model.showSection(.chat)
        model.workspace=["id":"deleted-chat","researchProjectId":"missing"]
        model.openResearchDestination(.database)
        await waitForNotebook(notebook)
        check(model.section == .chat && notebook.projectID==linked && model.error=="Linked research project was deleted",
              "an unavailable bound project leaves the chat open with visible feedback")
        available=[first]
        model.workspace=activeChat
        model.openResearchDestination(.notebook)
        await waitForNotebook(notebook)
        check(model.section == .chat && model.error=="Linked research project was deleted",
              "an already selected project is still rechecked if the linked chat opens it")

        available=[first,linked]
        model.workspace=["id":"chat-a","researchProjectId":first]
        notebook.accept(["id":"record-b","project_id":linked,"revision":1,"payload":["notes":"Keep this edit"]])
        notebook.dirty=true;failSave=true;calls=[]
        model.openResearchDestination(.database)
        await waitForNotebook(notebook)
        check(model.section == .chat && notebook.projectID==linked && notebook.dirty &&
              calls==["notebookSave "+linked] && model.error=="Unable to save the original record",
              "if saving fails, the linked database does not open and edits remain in the original project")

        model.workspace=["id":"unlinked-chat"];model.error=nil
        calls=[]
        model.navigating=true
        model.openResearchDestination(.notebook)
        check(model.section == .chat && calls.isEmpty,"research shortcuts wait until a chat selection has settled")
        model.navigating=false
        model.openResearchDestination(.notebook)
        check(model.showingNotebook && notebook.projectID==linked && calls.isEmpty,
              "an unlinked chat opens the manually selected research project")
    }

    @MainActor private static func waitForNotebook(_ notebook: NotebookModel) async {
        let limit=Date().addingTimeInterval(5)
        while notebook.busy && Date()<limit {await Task.yield()}
    }
}
