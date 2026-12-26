import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct WorkflowInputFields: View {
    let ports: [String: Any]
    @Binding var fields: [String: String]
    @Binding var files: [String: String]
    @Binding var flags: [String: Bool]
    var configuredFiles: [String: Any] = [:]
    var structuredObjects=false
    var hints:[String:Any]=[:]
    var inputOrder: [String] = []
    var propertyOrder: [String: [String]] = [:]

    private static func simpleObject(_ spec:[String:Any])->Bool {
        let properties=spec.object("properties")
        return spec.string("type")=="object" && !properties.isEmpty && properties.values.allSatisfy {
            guard let part=$0 as? [String:Any] else {return false}
            return ["number","integer","string"].contains(part.string("type")) && part["nullable"] as? Bool != true && part["choices"]==nil
        }
    }

    private func placeholder(_ value: Any?, fallback: String = "") -> String {
        let sample = (value as? String) ?? (value as? NSNumber)?.stringValue
        guard let sample, !sample.isEmpty else { return fallback }
        return String(format: L("例如 %@"), sample)
    }

    private var orderedPorts: [String] {
        let ordered = inputOrder.filter { ports[$0] != nil } + ports.keys.sorted().filter { !inputOrder.contains($0) }
        let files = ordered.filter { ports.object($0).string("type") == "file" }
        let objects = ordered.filter { structuredObjects && Self.simpleObject(ports.object($0)) }
        return files + ordered.filter { !files.contains($0) && !objects.contains($0) } + objects
    }

    private func heading(_ spec: [String: Any], key: String) -> String {
        let label = L(spec.string("description", key))
        let unit = spec.string("unit")
        return unit.isEmpty ? label : label + " (" + unit + ")"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            ForEach(orderedPorts, id: \.self) { key in
                let spec = ports.object(key)
                let label = heading(spec, key: key)
                switch spec.string("type") {
                case "file":
                    LabeledContent(label) {
                        let name = files[key].map { URL(fileURLWithPath: $0).lastPathComponent } ?? configuredFiles.object(key).string("name")
                        Button { choose(key, spec: spec) } label: {
                            Label(name.isEmpty ? L("选择文件…") : name, systemImage: name.isEmpty ? "doc" : "checkmark.circle")
                                .lineLimit(1).truncationMode(.middle)
                        }.buttonStyle(.bordered).accessibilityIdentifier("market.input." + key)
                    }
                case "object" where structuredObjects && Self.simpleObject(spec):
                    structuredInput(key: key, spec: spec, label: label)
                case "boolean":
                    Toggle(label, isOn: Binding(get: { flags[key] ?? false }, set: { flags[key] = $0 }))
                default:
                    let value = Binding(get: { fields[key] ?? "" }, set: { fields[key] = $0 })
                    if let choices = spec["choices"] as? [String] {
                        Picker(label, selection: value) {
                            Text(L("请选择")).tag("")
                            ForEach(choices,id:\.self) { Text($0).tag($0) }
                        }
                    } else {
                        LabeledContent(label) {
                            let type = spec.string("type")
                            TextField(placeholder(hints[key], fallback: ["array", "object"].contains(type) ? "JSON" : ""), text: value)
                                .textFieldStyle(.roundedBorder)
                                .accessibilityIdentifier("market.input."+key)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func structuredInput(key: String, spec: [String: Any], label: String) -> some View {
        let properties = spec.object("properties")
        let specified = (propertyOrder[key] ?? []).filter { properties[$0] != nil }
        let rest = properties.keys.filter { !specified.contains($0) }.sorted {
            (properties.object($0).string("unit"), $0) < (properties.object($1).string("unit"), $1)
        }
        let names = specified + rest
        let required = Set(spec["required"] as? [String] ?? names)
        let optional = names.filter { !required.contains($0) }
        VStack(alignment: .leading, spacing: 7) {
            if !required.isEmpty {
                Text(label).font(.subheadline.weight(.medium))
                objectFields(key: key, names: names.filter { required.contains($0) }, properties: properties)
            }
            if !optional.isEmpty {
                let group = required.isEmpty ? String(format: L("%@（选填）"), label) : L("其他可选字段")
                let count = optional.filter { !(fields[key + "." + $0] ?? "").isEmpty }.count
                DisclosureGroup(count == 0 ? group : String(format: L("%@ · 已填 %ld 项"), group, count)) {
                    objectFields(key: key, names: optional, properties: properties).padding(.top, 4)
                }.accessibilityIdentifier("market.input.group." + key)
            }
        }
    }

    private func objectFields(key: String, names: [String], properties: [String: Any]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(names, id: \.self) { name in
                let field = key + "." + name
                LabeledContent(heading(properties.object(name), key: name)) {
                    TextField(placeholder(hints.object(key)[name]), text: Binding(
                        get: { fields[field] ?? "" }, set: { fields[field] = $0 }))
                        .textFieldStyle(.roundedBorder).accessibilityIdentifier("market.input." + field)
                }
            }
        }
    }

    private func choose(_ key: String, spec: [String: Any]) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        if let extensions = spec["extensions"] as? [String] {
            panel.allowedContentTypes = extensions.compactMap { UTType(filenameExtension: $0) }
        }
        if panel.runModal() == .OK, let url = panel.url { files[key] = url.path }
    }

    static func values(ports: [String: Any], fields: [String: String], files: [String: String], flags: [String: Bool],
                       configuredFiles: [String: Any] = [:], structuredObjects:Bool=false) throws -> [String: Any] {
        var values: [String: Any] = [:]
        for key in ports.keys {
            let type = ports.object(key).string("type"), text = fields[key] ?? ""
            switch type {
            case "object" where structuredObjects && simpleObject(ports.object(key)):
                let spec=ports.object(key), parts=spec.object("properties")
                let required=Set(spec["required"] as? [String] ?? Array(parts.keys))
                var object:[String:Any]=[:]
                for name in parts.keys {
                    let nested=parts.object(name), entered=fields[key+"."+name] ?? ""
                    if entered.isEmpty {
                        if required.contains(name) {throw WorkflowInputError(L(nested.string("description",name))+" · "+L("请输入值"))}
                        continue
                    }
                    object[name]=try Self.values(ports:[name:nested],fields:[name:entered],files:[:],flags:[:])[name]
                }
                values[key]=object
            case "file": guard files[key] != nil || configuredFiles[key] != nil else { throw WorkflowInputError("请选择文件 " + key) }
            case "boolean": values[key] = flags[key] ?? false
            case "number":
                guard let n = Double(text), n.isFinite else { throw WorkflowInputError("请输入有效数值 " + key) }
                values[key] = n
            case "integer":
                guard let n = Int(text) else { throw WorkflowInputError("请输入整数 " + key) }
                values[key] = n
            case "array", "object":
                let value = try JSONSerialization.jsonObject(with: Data(text.utf8))
                guard type == "array" ? value is [Any] : value is [String: Any] else { throw WorkflowInputError("请检查 " + key + " 的 JSON 类型") }
                values[key] = value
            default:
                if let choices = ports.object(key)["choices"] as? [String], !choices.contains(text) {
                    throw WorkflowInputError("请选择 " + ports.object(key).string("description",key))
                }
                values[key] = text
            }
        }
        return values
    }
}
