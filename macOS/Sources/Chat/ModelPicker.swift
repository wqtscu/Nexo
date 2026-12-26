import SwiftUI

struct ModelPickerButton: View {
    @EnvironmentObject private var m: WorkspaceModel
    var showContext = false
    var body: some View {
        Menu {
            Section(L(m.providerID == "chatgpt" ? "ChatGPT 套餐" : "模型")) {
                ForEach(m.composerModelChoices) { item in
                    Button { m.chooseModelOptions(model:item.id) } label: {
                        if item.id == m.model { Label(item.title,systemImage:"checkmark") }
                        else { Text(item.title) }
                    }
                    .disabled((m.workspace["readFigure"] as? Bool == true || m.selectedReferences.contains { $0.kind == "image" }) && item.raw["vision"] as? Bool == false)
                }
            }
            if m.effortChoices.count > 1 {
                Section(L("推理强度")) {
                    ForEach(m.effortChoices) { item in
                        Button { m.chooseModelOptions(effort:item.id) } label: {
                            if item.id == m.reasoningEffort { Label(L(item.title),systemImage:"checkmark") }
                            else { Text(L(item.title)) }
                        }
                    }
                }
            }
            if showContext { ContextCapacityControl(inMenu: true) }
            Divider()
            Button(L("模型与连接…")) { m.showingSettings = true }
        } label: {
            HStack(spacing:5){
                Text(m.modelTitle).font(.system(size:13,weight:.medium)).lineLimit(1).truncationMode(.tail)
                    .frame(maxWidth:142)
                Image(systemName:"chevron.down").font(.system(size:9,weight:.medium))
            }.foregroundStyle(Ink.muted).frame(height:28)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().disabled(m.savingModelOptions || m.busy)
        .help(m.modelTitle + (m.effortChoices.count > 1 ? " · " + m.effortTitle : ""))
        .accessibilityLabel(String(format:L("模型与推理强度：%@"),m.modelTitle))
    }
}
