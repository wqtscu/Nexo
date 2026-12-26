import Foundation

// Local drafting and explicit association selection. No inference, model call,
// data migration, or changes to the notebook's revisioned storage contract.
enum NotebookEntryTemplate: String, CaseIterable, Identifiable {
  case blank, experiment, literature, analysis
  var id: String { rawValue }
  var title: String {
    switch self {
    case .blank: return "空白记录"
    case .experiment: return "实验过程"
    case .literature: return "文献阅读"
    case .analysis: return "数据分析"
    }
  }
  var notes: String {
    switch self {
    case .blank: return ""
    case .experiment: return "目的与假设\n\n样品、材料与条件\n\n操作步骤\n☐ \n\n观察、数据与异常\n\n结论与下一步\n"
    case .literature: return "阅读问题\n\n文献依据（添加原文关联后填写）\n\n方法与适用条件\n\n与本实验的联系\n\n尚待核实的问题\n"
    case .analysis: return "分析问题\n\n数据来源与实验条件\n\n处理步骤与参数\n\n数据观察\n\n文献解释与待验证假设\n\n下一步\n"
    }
  }
}

enum NotebookWorkflow {
  static func observationExcerpt(_ payload: [String: Any]) -> String {
    for key in ["captureText", "notes"] {
      let text=(payload[key] as? String ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
      if !text.isEmpty { return text.components(separatedBy:.newlines).first ?? text }
    }
    return ""
  }

  static func draftTitle(kind: String, date: String, existing: [String]) -> String {
    let base = "\(date) · \(kind == "protocol" ? "实验方案" : "实验记录")"
    let names = Set(existing)
    if !names.contains(base) { return base }
    var suffix = 2
    while names.contains("\(base) (\(suffix))") { suffix += 1 }
    return "\(base) (\(suffix))"
  }
  static func linkKey(_ link: [String: Any]) -> String {
    func text(_ key: String) -> String { link[key] as? String ?? "" }
    let kind = text("kind")
    let parts: [String]
    if kind == "literature" {
      // A document and two passages from it are three distinct references.
      // The backend adds the evidence ID after validating the PDF version.
      parts = [kind, text("projectId"), text("documentId"), String(link["page"] as? Int ?? 1), text("excerpt")]
    } else if kind == "chat" {
      parts = [kind, text("chatId")]
    } else {
      parts = [kind, text("chatId"), text("id"), kind == "figure" ? text("artifactId") : ""]
    }
    return String(data: (try? JSONSerialization.data(withJSONObject: parts)) ?? Data(), encoding: .utf8) ?? ""
  }
  static func sameReference(_ lhs: [String: Any], _ rhs: [String: Any]) -> Bool {
    let leftResource=lhs["resourceId"] as? String ?? "",rightResource=rhs["resourceId"] as? String ?? ""
    if !leftResource.isEmpty && !rightResource.isEmpty {
      return lhs["kind"] as? String == rhs["kind"] as? String && leftResource==rightResource
    }
    return linkKey(lhs)==linkKey(rhs)
  }
  static func mergeLinks(_ existing: [[String: Any]], _ added: [[String: Any]]) -> [[String: Any]] {
    // Existing links may refer to two immutable snapshots of the same source.
    // Never rewrite or collapse them merely because the user adds another item.
    var result=existing
    for item in added where !result.contains(where: { sameReference($0,item) }) { result.append(item) }
    return result
  }

}

struct NotebookLinkSelection {
  private(set) var items: [[String: Any]] = []
  func contains(_ item: [String: Any]) -> Bool {
    items.contains { NotebookWorkflow.sameReference($0,item) }
  }
  mutating func set(_ item: [String: Any], selected: Bool) {
    if selected {
      if !contains(item) { items.append(item) }
    } else { items.removeAll { NotebookWorkflow.sameReference($0,item) } }
  }
  mutating func clear() { items = [] }
}

struct CodexHandoffTask {
  struct Paper {
    let id: String
    let indexRevision: String
    let title: String

    var locator: [String: String] { ["document_id": id, "index_revision": indexRevision] }
  }

  enum Relationship: String {
    case direct, shared
  }

  private enum Source {
    case record(String, revision: Int)
    case dataset(String, revision: Int, sha256: String, visibleRows: Range<Int>?)
    case papers(Paper, Paper, Relationship)
  }

  private let scopeID: String
  private let title: String
  private let source: Source

  init(projectID: String, recordID: String, revision: Int, title: String) {
    scopeID = projectID
    self.title = title
    source = .record(recordID, revision: revision)
  }

  init?(projectID: String, datasetID: String, revision: Int, sha256: String, title: String, visibleRows: Range<Int>? = nil) {
    guard !projectID.isEmpty, !datasetID.isEmpty, revision > 0,
          sha256.count == 64, sha256.allSatisfy({ "0123456789abcdef".contains($0) }) else { return nil }
    scopeID = projectID
    self.title = title
    let page = visibleRows.flatMap { rows in
      rows.lowerBound >= 0 && !rows.isEmpty && rows.count <= 20 ? rows : nil
    }
    source = .dataset(datasetID, revision: revision, sha256: sha256, visibleRows: page)
  }

  init?(collectionID: String, first: Paper, second: Paper, relationship: Relationship) {
    guard !collectionID.isEmpty, !first.id.isEmpty, !second.id.isEmpty, first.id != second.id,
          !first.indexRevision.isEmpty || !second.indexRevision.isEmpty else { return nil }
    if relationship == .shared && (first.indexRevision.isEmpty || second.indexRevision.isEmpty) { return nil }
    scopeID = collectionID
    title = first.title + "  /  " + second.title
    source = .papers(first, second, relationship)
  }

  var scopeKind: String {
    if case .papers = source { return "collection" }
    return "project"
  }

  var displayTitle: String {
    switch source {
    case .record(_, let revision), .dataset(_, let revision, _, _): return title + " · v\(revision)"
    case .papers: return title
    }
  }

  var icon: String {
    switch source {
    case .record: return "doc.text"
    case .dataset: return "tablecells"
    case .papers: return "books.vertical"
    }
  }

  func matchesScope(kind: String, id: String, collectionIDs: [String] = []) -> Bool {
    if kind == scopeKind && id == scopeID { return true }
    return scopeKind == "collection" && kind == "project" && collectionIDs.contains(scopeID)
  }

  func prompt() throws -> String {
    let reference: [String: Any]
    let introduction: String
    let instructions: String
    switch source {
    case .record(let recordID, let revision):
      reference=["project_id":scopeID, "record_id":recordID, "revision":revision]
      introduction="请在 Nexo MCP 核对这条实验记录的已保存版本。"
      instructions="""
      先用 get_context 核对授权项目的 ID，再把 record_id 和 revision 传给 read_record。检查记录状态、相关原始数据和文献原页，区分观察结果、待核实的问题和下一步。找不到这版记录时请说明。
      若记录含 draftSources，请用此记录的 ID 作 draft_id，按其中的版本读取实验记录、原始数据和 PDF 原页。
      我需要实验计划时，请用 save_record_draft 提交待审核草稿，并把实际查阅的版本及页码写进 sources。提交后请提示我从 Nexo 窗口顶部打开草稿审核。
      """
    case .dataset(let datasetID, let revision, let sha256, let visibleRows):
      reference=["project_id":scopeID, "dataset_id":datasetID, "revision":revision, "sha256":sha256]
      introduction="请在 Nexo MCP 复核这个版本的数据集。"
      let startingRows = visibleRows.map { rows in
        "\n数据库当前显示第 \(rows.lowerBound + 1)–\(rows.upperBound) 行。可先用相同版本和指纹，传入 offset=\(rows.lowerBound) 和 limit=\(rows.count) 核对这段原始数据。"
      } ?? ""
      instructions="""
      先用 get_context 核对授权项目的 ID。将 dataset_id、revision 和 sha256 传给 preview_dataset，分页时沿用这三个值。用同样的值和需要检查的 fields 调用 summarize_dataset，由 Nexo 在本机计算整表统计。遇到版本或指纹不符时，请提示我从数据库重新复制任务。\(startingRows)
      报告所查的原始列、单位、缺失值和非数值。分别说明数据行数、已知的独立实验单元与缺少的实验条件。需要实验记录时，从授权项目查阅相关已保存版本。
      我需要复测计划时，请用 save_record_draft 提交待审核草稿，把实际复核的 dataset_id、revision 和 sha256 写入 sources.datasets。提交后请提示我从 Nexo 窗口顶部打开草稿审核。实验关联和计划确认留在 Nexo。
      """
    case .papers(let first, let second, let relationship):
      reference=["collection_id":scopeID, "first":first.locator, "second":second.locator, "mode":relationship.rawValue]
      introduction="请在 Nexo MCP 复核我从关系图选中的两篇论文。"
      instructions="""
      先用 get_context 确认 collection_id 已授权，再用上面的 JSON 调用 read_paper_relation。列出可核对的引用方向或共同参考，并标注各自的物理 PDF 页。若关系或索引版本变化，请提示我刷新 Nexo 的关系图后重新复制任务。
      比较两篇论文的研究条件或结果时，按各自 document_id 调用 search_papers，使用匹配的 index_revision 和物理页码调用 read_paper_page。仅有题录、正文证据不足或条件不能直接比较时请注明。引用条目用于证明书目关系，支持或冲突须由正文证据判断。
      """
    }
    let data = try JSONSerialization.data(withJSONObject: reference, options: .sortedKeys)
    let target = String(decoding: data, as: UTF8.self)
    return "\(introduction)\n\(target)\n\n\(instructions)"
  }
}
