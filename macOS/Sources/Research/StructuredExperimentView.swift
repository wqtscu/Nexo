import SwiftUI

// Schema-driven capture follows the visible structured-table / linked-resource
// workflow documented by Benchling and eLabFTW. No remote inference is performed.

struct StructuredExperimentView: View {
  @ObservedObject var n: NotebookModel
  var showNotes: () -> Void
  var addAttachment: () -> Void
  @State private var pendingDomain = ""
  @State private var confirmDomain = false
  @State private var removingStep = ""
  @State private var confirmRemoval = false
  @State private var lastAddedStep = ""
  @State private var candidateReview: StructuredCandidateReviewRequest?
  @State private var showCompleteness = false
  private var value: [String:Any] { n.payload.object("structuredExperiment") }
  private var domains: [[String:Any]] { n.domainCatalog.objects("domains") }
  private var domain: [String:Any] { domains.first{$0.string("id")==value.string("domain")} ?? [:] }
  private var steps: [[String:Any]] { value.objects("steps") }
  private var fields: [[String:Any]] { domain.objects("fields") }
  private var missing: Int { fields.filter{StructuredExperimentDraft.text(value.object("fields")[$0.string("key")]).isEmpty}.count }
  var body: some View {
    VStack(alignment:.leading,spacing:20) {
      TextField("未命名实验",text:Binding(get:{n.payload.string("name")},set:{n.edit("name",$0)}))
        .textFieldStyle(.plain).font(.system(size:24,weight:.semibold)).accessibilityLabel("实验标题")
      if value.isEmpty {
        Text("这是一条已有记录。正文和资料保持原样，可在这里补充机器可读的实验条件与步骤。").foregroundStyle(Ink.muted)
        Button("开始结构化记录"){n.edit("structuredExperiment",StructuredExperimentDraft.empty())}.buttonStyle(StudioButton(primary:true))
      } else {
        identitySection
        LazyVGrid(columns:[GridItem(.adaptive(minimum:210),alignment:.leading)],alignment:.leading,spacing:12) {
          HStack {
            TextField("实验日期 · 可留空",text:Binding(get:{n.payload.string("experimentDate")},set:{n.edit("experimentDate",$0)})).textFieldStyle(.roundedBorder).accessibilityLabel("实验日期")
            Button("设为今天"){n.edit("experimentDate",NotebookModel.today)}.font(.caption)
          }
          Picker("状态",selection:Binding(get:{n.payload.string("status","planned")},set:{n.edit("status",$0)})) {
            Text("计划中").tag("planned");Text("进行中").tag("running");Text("已完成").tag("complete");Text("未达预期").tag("failed");Text("已归档").tag("archived")
          }.disabled(n.reviewState=="draft")
        }
        completenessSummary
        VStack(alignment:.leading,spacing:10) {
          Text("样品与重复设计").font(.headline)
          LazyVGrid(columns:[GridItem(.adaptive(minimum:210),alignment:.top)],alignment:.leading,spacing:12) {
            labeledText("样品编号",key:"sampleId",hint:"例如 S-001")
            labeledText("独立实验单元编号",key:"experimentalUnitId",hint:"例如电池 C-001 / 试片 M-001")
          }
          Picker("重复类型",selection:Binding(get:{value.string("replicateKind","unknown")},set:{update("replicateKind",$0)})) {
            Text("尚未确认").tag("unknown"); Text("独立重复").tag("independent"); Text("同一单元重复测量").tag("repeated")
          }
          Text("同一电池的多圈、同一试片的多次测量不是独立样本。尚未确认时保留未知，避免后续分析误计样本量。").font(.caption).foregroundStyle(Ink.muted)
          if value.string("replicateKind","unknown") != "unknown" && value.string("experimentalUnitId").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {
            Text("单元编号可以暂时留空。重复类型会原样保存，但不能仅凭声明核实独立样本数。").font(.caption).foregroundStyle(Ink.muted)
          }
        }.padding(16).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:10))
        if domains.isEmpty {
          Text("结构化字段目录尚未加载。已有内容不会被更改。").foregroundStyle(Ink.muted)
          Button("重试加载字段"){n.run{n.domainCatalog=try await n.rpc("notebookDomainCatalog")}}
        } else {
          VStack(alignment:.leading,spacing:12) {
            HStack {Text("实验条件").font(.headline);Spacer();Text("已记录 \(fields.count-missing) 项 · 其余可留空").font(.caption).foregroundStyle(Ink.muted)}
            Text("按实际情况填写；空白表示未知，不会自动补为 0。单位固定显示在字段旁。").font(.caption).foregroundStyle(Ink.muted)
            fieldGrid(fields,values:value.object("fields"),path:"fields") {key,newValue in
              var values=value.object("fields");values[key]=newValue;update("fields",values)
            }
          }
          VStack(alignment:.leading,spacing:12) {
            HStack {Text("操作步骤").font(.headline);Spacer();Text("\(steps.count) / 100 步").font(.caption).foregroundStyle(Ink.muted)}
            Text("选择下方操作即可添加；按实际顺序填写参数和观察，同类操作可重复添加。").font(.caption).foregroundStyle(Ink.muted)
            operationPalette
            if steps.isEmpty {Label("尚未添加操作",systemImage:"list.number").font(.caption).foregroundStyle(Ink.muted).padding(.vertical,6)}
            ForEach(steps.map{Entry(raw:$0)}) { entry in stepCard(entry.raw) }
          }
        }
        VStack(alignment:.leading,spacing:10) {
          Text("文字与音频补充").font(.headline)
          Text("完整文字、表格和资料卡保留在“正文”。先添加 m4a / wav / caf 音频，再主动启动本地转写。不会自动录音、下载模型、上传或提取实验参数；转写结果需人工核对。").font(.caption).foregroundStyle(Ink.muted)
          ViewThatFits(in:.horizontal) {
            HStack {Button("编辑正文",action:showNotes);Button("添加音频 / 文件附件",action:addAttachment);transcribeButton}
            VStack(alignment:.leading,spacing:8) {Button("编辑正文",action:showNotes);Button("添加音频 / 文件附件",action:addAttachment);transcribeButton}
          }
          Button("从文字 / 转写提取候选",action:loadCandidates).disabled(n.busy)
          Text("仅识别明确字段名、数值和单位；本地规则，不推断、不换算。确认前不会填入实验条件。").font(.caption).foregroundStyle(Ink.muted)
          ForEach(Array(n.payload.objects("transcripts").enumerated()),id:\.offset) {_,transcript in
            VStack(alignment:.leading,spacing:6) {
              let filename=n.records.first{$0.id==transcript.string("asset_id")}?.raw.object("payload").string("filename") ?? "音频附件"
              Label(filename+" · 机器转写，待核对",systemImage:"waveform").font(.caption).foregroundStyle(.orange)
              Text(transcript.string("text")).font(.system(size:13)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
            }.padding(10).background(Ink.canvas,in:RoundedRectangle(cornerRadius:6))
          }
        }.padding(16).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:10))
      }
    }
    .onChange(of:n.selectedID){_,_ in showCompleteness=false}
    .workspacePage(item:$candidateReview) {request in StructuredCandidateReviewSheet(n:n,request:request)}
    .alert("切换实验领域？",isPresented:$confirmDomain) {
      Button("取消",role:.cancel){pendingDomain=""}
      Button("切换并清空条件与步骤",role:.destructive){switchDomain(pendingDomain)}
    } message: {Text("当前领域的条件和操作步骤将清空。样品编号、身份、正文、附件及资料关联会保留；已保存版本可从版本历史恢复。")}
    .alert("移除此操作？",isPresented:$confirmRemoval) {
      Button("取消",role:.cancel){removingStep=""}
      Button("移除",role:.destructive){removeStep()}
    } message:{Text("该操作的参数和观察也会移除。其他步骤与关联数据不变。")}
  }
  private var completenessSummary: some View {
    let hints=StructuredCompleteness.hints(payload:n.payload)
    return VStack(alignment:.leading,spacing:8) {
      Label("可以先记一部分，空白按未知保存，不会自动填数。",systemImage:"info.circle").font(.caption).foregroundStyle(Ink.muted)
      if !hints.isEmpty {
        DisclosureGroup(isExpanded:$showCompleteness) {
          VStack(alignment:.leading,spacing:10) {
            ForEach(hints) {hint in
              VStack(alignment:.leading,spacing:3) {
                Text(hint.title).font(.caption).fontWeight(.medium)
                Text(hint.detail).font(.caption).foregroundStyle(Ink.muted)
              }.frame(maxWidth:.infinity,alignment:.leading)
            }
          }.padding(.top,8)
        } label: {
          HStack {Text("有助于后续分析的待补信息 · \(hints.count) 项");Spacer();Text("不影响保存").foregroundStyle(Ink.muted)}.font(.caption)
        }
      }
    }.padding(12).background(Ink.accent.opacity(0.04),in:RoundedRectangle(cornerRadius:8))
  }
  private func loadCandidates() {
    let record=n.selectedID,project=n.projectID
    n.run {
      try await n.save()
      guard n.selectedID==record,n.projectID==project else{return}
      let snapshot=n.payload,revision=n.revision
      n.activity="提取本地候选…"
      defer{n.activity=""}
      let response=try await n.rpc("notebookStructuredCandidates",["project_id":project,"id":record])
      guard n.selectedID==record,n.projectID==project,n.revision==revision,
        response.int("recordRevision")==revision,!n.dirty,
        NSDictionary(dictionary:n.payload).isEqual(to:snapshot) else {
        throw NSError(domain:"Notebook",code:1,userInfo:[NSLocalizedDescriptionKey:"记录在提取期间已更改，请重新提取候选。"])
      }
      candidateReview=StructuredCandidateReviewRequest(recordID:record,projectID:project,revision:revision,payload:snapshot,response:response)
    }
  }
  private var transcribeButton: some View {
    Button(n.busy ? "处理中…":"本地转写音频") {
      let record=n.selectedID,project=n.projectID
      n.run {
        try await n.save()
        n.activity="本地转写中…"
        defer{n.activity=""}
        let response=try await n.rpc("notebookTranscribeLocal",["project_id":project,"id":record])
        guard n.selectedID==record,n.projectID==project else{return}
        let saved=response.object("record")
        guard !saved.isEmpty else{throw NSError(domain:"Notebook",code:1,userInfo:[NSLocalizedDescriptionKey:"本地转写未返回记录，请重试。"])}
        if n.dirty {n.revision=saved.int("revision");n.payload["transcripts"]=saved.object("payload")["transcripts"];try await n.save()}
        else {n.accept(saved)}
        try await n.load()
        n.notice="本地转写完成，请核对原音频"
      }
    }.disabled(n.busy || (n.payload["attachment_ids"] as? [String] ?? []).isEmpty)
  }
  private var identitySection: some View {
    LazyVGrid(columns:[GridItem(.adaptive(minimum:210),alignment:.leading)],alignment:.leading,spacing:12) {
      Picker("领域",selection:Binding(get:{value.string("domain","general")},set:{target in
        guard target != value.string("domain") else{return}
        if !value.object("fields").isEmpty || !steps.isEmpty || n.structuredInputDrafts.contains(where:{$0.key.hasPrefix(n.selectedID+"/") && !$0.value.isEmpty}) {pendingDomain=target;confirmDomain=true}
        else {switchDomain(target)}
      })) {Text("通用实验").tag("general");Text("电池").tag("battery");Text("金属腐蚀").tag("corrosion")}
      Picker("身份",selection:Binding(get:{value.string("role","researcher")},set:{update("role",$0)})) {
        Text("研究人员").tag("researcher");Text("学生").tag("student");Text("实验技术人员").tag("technician")
      }
      Text(value.string("role")=="student" ? "建议先填写样品与条件，再逐步记录操作和观察。" : value.string("role")=="technician" ? "按实际执行参数记录；偏差和异常填写在对应步骤的观察中。" : "记录可比较的条件、独立实验单元和操作顺序，为后续分析提供依据。")
        .font(.caption).foregroundStyle(Ink.muted)
    }
  }
  private func labeledText(_ title:String,key:String,hint:String)->some View {
    VStack(alignment:.leading,spacing:5) {Text(title).font(.caption).foregroundStyle(Ink.muted);TextField(hint,text:Binding(get:{value.string(key)},set:{update(key,$0)})).textFieldStyle(.roundedBorder).accessibilityLabel(title)}
  }
  // Visible reusable operation templates avoid transient menus inside the
  // scrollable notebook. Each button remains a stable keyboard/AX target.
  private var operationPalette: some View {
    LazyVGrid(columns:[GridItem(.adaptive(minimum:200),spacing:10,alignment:.leading)],alignment:.leading,spacing:10) {
      ForEach(domain.objects("operations").map{Entry(raw:$0)}) {operation in
        Button {
          guard steps.count<100 else{return}
          let id=UUID().uuidString
          var list=steps
          list.append(["id":id,"type":operation.id,"values":[:],"observation":""])
          update("steps",list)
          lastAddedStep=id
        } label: {
          HStack(spacing:10) {
            Image(systemName:"plus.circle.fill").font(.system(size:18)).foregroundStyle(Ink.accent)
            VStack(alignment:.leading,spacing:4) {
              Text(operation.raw.string("title")).font(.system(size:12,weight:.medium)).foregroundStyle(Ink.text).multilineTextAlignment(.leading)
              Text("\(operation.raw.objects("fields").count) 项参数 · 添加到末尾").font(.system(size:10)).foregroundStyle(Ink.muted)
            }
            Spacer(minLength:0)
          }.padding(12).frame(maxWidth:.infinity,minHeight:54,alignment:.leading)
            .background(Ink.accent.opacity(0.05),in:RoundedRectangle(cornerRadius:8))
            .overlay(RoundedRectangle(cornerRadius:8).stroke(Ink.accent.opacity(0.18),lineWidth:1))
            .contentShape(RoundedRectangle(cornerRadius:8))
        }.buttonStyle(.plain).disabled(steps.count>=100)
          .accessibilityLabel("添加操作："+operation.raw.string("title"))
          .help("追加一条"+operation.raw.string("title")+"操作，不改变已有步骤")
      }
    }
  }
  private func stepCard(_ step:[String:Any])->some View {
    let id=step.string("id")
    let index=steps.firstIndex{$0.string("id")==id} ?? 0
    let operation=domain.objects("operations").first{$0.string("id")==step.string("type")} ?? [:]
    return VStack(alignment:.leading,spacing:12) {
      HStack {
        Text("\(index+1). \(operation.string("title",step.string("type")))").fontWeight(.semibold)
        if id==lastAddedStep {Text("新添加").font(.system(size:10,weight:.medium)).foregroundStyle(Ink.accent)}
        Spacer()
        Button{moveStep(id,by:-1)}label:{Image(systemName:"arrow.up")}.disabled(index==0).help("上移步骤").accessibilityLabel("上移步骤")
        Button{moveStep(id,by:1)}label:{Image(systemName:"arrow.down")}.disabled(index==steps.count-1).help("下移步骤").accessibilityLabel("下移步骤")
        Button{removingStep=id;confirmRemoval=true}label:{Image(systemName:"trash")}.help("移除步骤").accessibilityLabel("移除步骤")
      }
      fieldGrid(operation.objects("fields"),values:step.object("values"),path:"step.\(id)") {key,newValue in
        changeStep(id){s in var values=s.object("values");values[key]=newValue;s["values"]=values}
      }
      TextField("观察、偏差与异常（可选）",text:Binding(get:{steps.first{$0.string("id")==id}?.string("observation") ?? ""},set:{text in changeStep(id){$0["observation"]=text}}),axis:.vertical).lineLimit(2...5).textFieldStyle(.roundedBorder)
    }.padding(16).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:10))
  }
  private func fieldGrid(_ definitions:[[String:Any]],values:[String:Any],path:String,change:@escaping(String,Any?)->Void)->some View {
    LazyVGrid(columns:[GridItem(.adaptive(minimum:210),alignment:.top)],alignment:.leading,spacing:12) {
      ForEach(Array(definitions.enumerated()),id:\.offset) {_,definition in
        StructuredExperimentField(n:n,definition:definition,value:values[definition.string("key")],path:path+"."+definition.string("key")){change(definition.string("key"),$0)}
      }
    }
  }
  private func update(_ key:String,_ newValue:Any) {var v=value;v[key]=newValue;n.edit("structuredExperiment",v)}
  private func switchDomain(_ target:String) {
    guard !target.isEmpty else{return}
    n.clearStructuredDrafts()
    var v=value;v["domain"]=target;v["fields"]=[String:Any]();v["steps"]=[[String:Any]]();n.edit("structuredExperiment",v);pendingDomain=""
  }
  private func changeStep(_ id:String,change:(inout [String:Any])->Void) {var list=steps;guard let i=list.firstIndex(where:{$0.string("id")==id}) else{return};change(&list[i]);update("steps",list)}
  private func moveStep(_ id:String,by delta:Int) {var list=steps;guard let i=list.firstIndex(where:{$0.string("id")==id}),list.indices.contains(i+delta) else{return};list.swapAt(i,i+delta);update("steps",list)}
  private func removeStep() {n.clearStructuredDrafts(path:"step.\(removingStep).");update("steps",steps.filter{$0.string("id") != removingStep});removingStep=""}
}

private struct StructuredExperimentField: View {
  @ObservedObject var n: NotebookModel
  let definition:[String:Any]
  let value:Any?
  let path:String
  var change:(Any?)->Void
  private var draftKey:String {n.selectedID+"/"+path}
  private var text:String {n.structuredInputDrafts[draftKey] ?? StructuredExperimentDraft.text(value)}
  var body: some View {
    VStack(alignment:.leading,spacing:5) {
      HStack {Text(definition.string("label")).font(.caption);if !definition.string("unit").isEmpty {Text("(\(definition.string("unit")))").font(.caption).foregroundStyle(Ink.muted)}}
      if definition.string("type")=="select" {
        Picker(definition.string("label"),selection:Binding(get:{StructuredExperimentDraft.text(value)},set:{change($0.isEmpty ? nil:$0)})) {
          Text("未填写").tag("");ForEach(definition["options"] as? [String] ?? [],id:\.self){Text($0).tag($0)}
        }.labelsHidden()
      } else {
        TextField(definition.string("type")=="number" ? "未填写 · 数值":"未填写",text:Binding(get:{text},set:{raw in
          if definition.string("type")=="number" {
            n.structuredInputDrafts[draftKey]=raw
            if raw.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {n.structuredInputErrors.removeValue(forKey:draftKey);change(nil)}
            else if let number=StructuredExperimentDraft.number(raw) {n.structuredInputErrors.removeValue(forKey:draftKey);change(number)}
            else {n.structuredInputErrors[draftKey]=definition.string("label");n.dirty=true;n.notice="数值待修正"}
          } else {change(raw.isEmpty ? nil:raw)}
        })).textFieldStyle(.roundedBorder).accessibilityLabel(definition.string("label")+" "+definition.string("unit"))
        if n.structuredInputErrors[draftKey] != nil {Text("请输入有限数值（如 1.5 或 1e-3），修正后才能保存。") .font(.caption).foregroundStyle(.orange)}
      }
    }.frame(maxWidth:.infinity,alignment:.leading)
  }
}


private struct StructuredCandidateReviewRequest: Identifiable {
  let id=UUID()
  let recordID:String
  let projectID:String
  let revision:Int
  let payload:[String:Any]
  let response:[String:Any]
}

private struct StructuredCandidateReviewSheet: View {
  @ObservedObject var n:NotebookModel
  let request:StructuredCandidateReviewRequest
  @Environment(\.dismiss) private var dismiss
  @State private var selected=Set<Int>()
  @State private var issue=""
  private var candidates:[[String:Any]] {request.response.objects("candidates")}
  private var unchanged:Bool {
    n.selectedID==request.recordID && n.projectID==request.projectID && n.revision==request.revision && !n.dirty
      && NSDictionary(dictionary:n.payload).isEqual(to:request.payload)
      && !n.structuredInputErrors.keys.contains{$0.hasPrefix(request.recordID+"/")}
  }
  var body:some View {
    VStack(alignment:.leading,spacing:16) {
      HStack {Text("核对结构化候选").font(.title3).fontWeight(.semibold);Spacer();Button("取消"){dismiss()}}
      Text("仅识别明确字段名、数值和单位。每项都默认未选中；请对照原话核实，勾选后再填入。已有值会明确显示，选中表示同意替换。").font(.caption).foregroundStyle(Ink.muted)
      ScrollView {
        VStack(alignment:.leading,spacing:12) {
          if candidates.isEmpty {Text("没有找到可确认的候选。可在正文使用“环境温度 25 °C”这类明确字段名、数值和单位，然后重试；不要补写未测量的条件。").foregroundStyle(Ink.muted).padding(.vertical,20)}
          ForEach(Array(candidates.enumerated()),id:\.offset) {index,candidate in
            Toggle(isOn:Binding(get:{selected.contains(index)},set:{checked in if checked {selected.insert(index)} else {selected.remove(index)}})) {
              VStack(alignment:.leading,spacing:7) {
                Text(candidate.string("label")+"："+StructuredExperimentDraft.text(candidate["value"])+" "+candidate.string("unit")).fontWeight(.medium)
                if let previous=candidate["existingValue"],!(previous is NSNull) {
                  Text("当前值："+StructuredExperimentDraft.text(previous)+" "+candidate.string("unit")+" · 勾选后替换").font(.caption).foregroundStyle(.orange)
                }
                Text(candidate.string("source")=="notes" ? "来源：正文":"来源：机器转写（请核对原音频）").font(.caption).foregroundStyle(Ink.muted)
                Text(candidate.string("quote")).font(.system(size:12)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
              }.padding(.vertical,5)
            }.toggleStyle(.checkbox).padding(12).frame(maxWidth:.infinity,alignment:.leading)
              .background(Ink.sidebar,in:RoundedRectangle(cornerRadius:8))
          }
          ForEach(request.response["limitations"] as? [String] ?? [],id:\.self) {Text($0).font(.caption).foregroundStyle(Ink.muted)}
        }
      }
      if !unchanged {Text("记录或来源已更改，请取消后重新提取，避免覆盖新修改。").font(.caption).foregroundStyle(.orange)}
      if !issue.isEmpty {Text(issue).font(.caption).foregroundStyle(.orange)}
      HStack {Text("已选 \(selected.count) / \(candidates.count) 项").font(.caption).foregroundStyle(Ink.muted);Spacer();Button("确认填入",action:apply).buttonStyle(StudioButton(primary:true)).disabled(selected.isEmpty || !unchanged || n.busy)}
    }.padding(24).frame(maxWidth:560,maxHeight:.infinity,alignment:.topLeading)
  }
  private func apply() {
    guard unchanged,!n.busy else{issue="记录已更改，请重新提取。";return}
    var structured=n.payload.object("structuredExperiment")
    let catalog=n.domainCatalog.objects("domains").first{$0.string("id")==structured.string("domain")} ?? [:]
    let definitions=catalog.objects("fields")
    var values=structured.object("fields")
    var checked:[(String,Double)]=[]
    for index in selected.sorted() {
      guard candidates.indices.contains(index) else{continue}
      let candidate=candidates[index],key=candidate.string("key"),source=candidate.string("source"),quote=candidate.string("quote")
      let sourceText:String
      if source=="notes" {sourceText=n.payload.string("notes")}
      else if source.hasPrefix("transcript:") {sourceText=n.payload.objects("transcripts").first{$0.string("asset_id")==String(source.dropFirst("transcript:".count))}?.string("text") ?? ""}
      else {sourceText=""}
      guard definitions.contains(where:{$0.string("key")==key && $0.string("type")=="number" && $0.string("unit")==candidate.string("unit")}),
        let number=candidate["value"] as? NSNumber,number.doubleValue.isFinite,
        !quote.isEmpty,sourceText.contains(quote) else {issue="候选与当前字段或原话不一致，请取消后重新提取。";return}
      checked.append((key,number.doubleValue))
    }
    for (key,number) in checked {
      values[key]=number
      let draftKey=request.recordID+"/fields."+key
      n.structuredInputDrafts.removeValue(forKey:draftKey)
      n.structuredInputErrors.removeValue(forKey:draftKey)
    }
    structured["fields"]=values
    n.edit("structuredExperiment",structured)
    dismiss()
  }
}
