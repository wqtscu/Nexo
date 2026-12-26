import SwiftUI

private struct MethodSource:Identifiable {
    let id:String
    let file:Bool
    var included:Bool
    var label:String
    var page:String
    var rows:String

    init(input:String,spec:[String:Any],existing:[String:Any]?) {
        id=input; file=spec.string("type")=="file"; included=existing != nil
        label=existing?.string("label") ?? spec.string("description",input)
        page=existing?.string("pageInput") ?? ""
        if let number=existing?["page"] as? Int {page=String(number)}
        let locator=existing?.object("rowsFrom") ?? [:]
        rows=([locator.string("port")] + (locator["path"] as? [Any] ?? []).map{String(describing:$0)})
            .filter{!$0.isEmpty}.joined(separator:".")
    }

    var raw:[String:Any] {
        var value:[String:Any]=["input":id,"label":label]
        if !page.isEmpty {
            if let n=Int(page) {value["page"]=n} else {value["pageInput"]=page}
        }
        let parts=rows.components(separatedBy:".")
        if !rows.isEmpty {
            value["rowsFrom"]=["port":parts[0],"path":parts.dropFirst().map { part -> Any in
                if let n=Int(part) {return n}; return part
            }] as [String:Any]
        }
        return value
    }
}

private struct MethodField: Identifiable {
    let id=UUID()
    var label:String
    var port:String
    var path:String
    var mode:String
    init(_ raw:[String:Any]) {
        label=raw.string("label"); port=raw.string("port")
        path=(raw["path"] as? [Any] ?? []).map{String(describing:$0)}.joined(separator:".")
        mode=raw["count"] as? Bool == true ? "count" : raw.string("kind","metric")
    }
    var raw:[String:Any] {
        var result:[String:Any]=["label":label,"port":port]
        if !path.isEmpty {
            result["path"]=path.components(separatedBy:".").map { part -> Any in
                if let index=Int(part) {return index}; return part
            }
        }
        if mode=="count" {result["count"]=true}
        if mode=="warning" {result["kind"]="warning"}
        return result
    }

    func unit(in outputs: [String: Any]) -> String {
        guard mode != "count" else { return "" }
        var schema = outputs.object(port).object("schema")
        for component in path.split(separator: ".") {
            switch schema.string("type") {
            case "object":
                schema = schema.object("properties").object(String(component))
            case "array":
                guard let index = Int(component), index >= 0 else { return "" }
                let tuple = schema.objects("prefixItems")
                schema = tuple.indices.contains(index) ? tuple[index] : schema.object("items")
            default:
                return ""
            }
        }
        return schema.string("unit")
    }
}

struct MethodSettingsSheet:View {
    @Environment(\.dismiss) private var dismiss
    let document:[String:Any]
    let save:([String:Any]) async throws -> Void
    @State private var fields:[MethodField]=[]
    @State private var sources:[MethodSource]=[]
    @State private var note=""
    @State private var exampleJSON=""
    @State private var selected=0
    @State private var editingField: UUID?
    @State private var error=""
    @State private var busy=false
    private var ports:[String] {document.object("outputs").keys.sorted()}

    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            Text(L("结果说明与验收样例")).font(.headline)
            Picker("",selection:$selected) {
                Text(L("结果字段")).tag(0)
                Text(L("验收样例")).tag(1)
                Text(L("输入依据")).tag(2)
            }.pickerStyle(.segmented).labelsHidden()
            if selected==0 {
                ScrollView {
                    VStack(alignment:.leading,spacing:10) {
                        ForEach($fields) { $field in
                            let fieldID = field.id
                            DisclosureGroup(isExpanded: Binding(get: { editingField == fieldID }, set: { expanded in
                                editingField = expanded ? fieldID : nil
                            })) {
                                VStack(alignment: .leading, spacing: 6) {
                                    LabeledContent(L("字段显示名称")) { TextField("", text: $field.label) }
                                    Picker(L("输出端口"),selection:$field.port) {
                                        ForEach(ports,id:\.self) { Text($0).tag($0) }
                                    }
                                    LabeledContent(L("字段路径")) { TextField("peaks.0.width", text: $field.path) }
                                    Picker(L("显示方式"),selection:$field.mode) {
                                        Text(L("指标")).tag("metric")
                                        Text(L("条件提示")).tag("warning")
                                        Text(L("条数")).tag("count")
                                    }
                                    Button(L("移除字段"), role: .destructive) {
                                        editingField = nil
                                        fields.removeAll { $0.id == fieldID }
                                    }.buttonStyle(.link)
                                }.padding(.vertical, 5)
                            } label: {
                                HStack(spacing: 8) {
                                    Text(field.label.isEmpty ? L("新字段") : field.label)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    let unit = field.unit(in: document.object("outputs"))
                                    if !unit.isEmpty { Text(unit).foregroundStyle(Ink.muted) }
                                    if field.mode == "warning" { Text(L("条件提示")).foregroundStyle(Ink.muted) }
                                    if field.mode == "count" { Text(L("条数")).foregroundStyle(Ink.muted) }
                                }
                            }
                            Divider()
                        }
                        Button(L("添加结果字段")) {
                            let field = MethodField(["port": ports.first ?? ""])
                            fields.append(field)
                            editingField = field.id
                        }.disabled(fields.count>=16)
                        LabeledContent(L("方法适用条件")) {
                            TextField("", text: $note, axis: .vertical).lineLimit(2...4)
                        }
                    }.padding(3)
                }
            } else if selected==1 {
                Text(L("请填写可分享的输入和独立核对过的预期输出。样例随方法一起导出。"))
                    .font(.callout)
                TextEditor(text:$exampleJSON).font(.system(.caption,design:.monospaced))
                    .accessibilityIdentifier("method.examples.json")
            } else {
                ScrollView {
                    VStack(alignment:.leading,spacing:10) {
                        ForEach($sources) { $source in
                            let name = document.object("inputs").object(source.id).string("description",source.id)
                            Toggle(L(name), isOn: $source.included)
                            if source.included {
                                LabeledContent(L("依据名称")) { TextField("", text: $source.label) }
                                if source.file {
                                    TextField(L("PDF 页码或页码输入名（可选）"),text:$source.page)
                                    TextField(L("原始行号的输出路径（可选）"),text:$source.rows)
                                }
                                if source.id != name {
                                    Text(source.id).font(.caption.monospaced()).foregroundStyle(Ink.muted).textSelection(.enabled)
                                }
                            }
                        }
                    }.padding(4)
                }
            }
            if !error.isEmpty {Text(error).foregroundStyle(.orange).font(.caption).textSelection(.enabled)}
            HStack {
                Button(L("取消")) {dismiss()}.disabled(busy)
                Spacer()
                Button(L("保存")) {Task{await commit()}}.disabled(busy)
            }
        }.padding(20).frame(width:590,height:475).onAppear {
            let card=document.object("resultCard")
            fields=card.objects("fields").map(MethodField.init)
            let existing=card.objects("sources")
            let order=existing.map{$0.string("input")}
            let inputs=document.object("inputs")
            sources=(order + inputs.keys.sorted().filter{!order.contains($0)}).map { key in
                MethodSource(input:key,spec:inputs.object(key),existing:existing.first{$0.string("input")==key})
            }
            note=card.string("note")
            if let data=try? JSONSerialization.data(withJSONObject:document.objects("examples"),options:[.prettyPrinted,.sortedKeys]) {
                exampleJSON=String(decoding:data,as:UTF8.self)
            }
        }.interactiveDismissDisabled(busy)
    }

    private func commit() async {
        guard !busy else{return}; busy=true; defer{busy=false}
        do {
            var updated=document, card=document.object("resultCard")
            let selectedSources=sources.filter(\.included).map(\.raw)
            if fields.isEmpty && (!note.isEmpty || !selectedSources.isEmpty) {
                throw NSError(domain:"Nexo",code:1,userInfo:[NSLocalizedDescriptionKey:L("请至少添加一个结果字段")])
            }
            if fields.isEmpty {updated.removeValue(forKey:"resultCard")} else {
                card["fields"]=fields.map(\.raw)
                if selectedSources.isEmpty {card.removeValue(forKey:"sources")} else {card["sources"]=selectedSources}
                if note.isEmpty {card.removeValue(forKey:"note")} else {card["note"]=note}
                updated["resultCard"]=card
            }
            guard let examples=try JSONSerialization.jsonObject(with:Data(exampleJSON.utf8)) as? [[String:Any]] else {
                throw NSError(domain:"Nexo",code:1,userInfo:[NSLocalizedDescriptionKey:L("验收样例必须是 JSON 数组")])
            }
            updated["examples"]=examples
            try await save(updated); dismiss()
        } catch {self.error=error.localizedDescription}
    }
}
