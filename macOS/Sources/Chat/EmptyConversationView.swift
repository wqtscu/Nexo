import SwiftUI

struct EmptyConversationView: View {
    @EnvironmentObject var m:WorkspaceModel
    var body:some View {
        let hasInputs = !m.selectedReferences.isEmpty || !m.workspace.string("projectRootId").isEmpty ||
            !m.datasets.isEmpty || m.figures.contains { $0.raw["hasArtifact"] as? Bool == true }
        HStack(spacing: 10) {
            if m.isDots { DotsAvatar(size: 28) }
            Text(m.isDots ? "Nexo Dots" : L(hasInputs ? "继续你的研究" : "想研究什么？"))
                .font(.system(size: 28, weight: .semibold)).tracking(-0.55)
                .foregroundStyle(Ink.text).multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
        }
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier("chat.home")
    }
}

enum ResearchShortcut: String, CaseIterable, Identifiable {
    case attach, references, compare, literature, tool, chart
    var id:String {rawValue}
    var name:String {
        switch self {
        case .attach: return "添加文件…"
        case .references: return "引用工作区对象"
        case .compare: return "对比实验"
        case .literature: return "核对文献"
        case .tool: return "创建分析工具"
        case .chart: return "绘制图表"
        }
    }
    var icon:String {
        switch self {
        case .attach: return "paperclip"
        case .references: return "at"
        case .compare: return "rectangle.split.2x1"
        case .literature: return "text.book.closed"
        case .tool: return "hammer"
        case .chart: return "chart.xyaxis.line"
        }
    }
    var template:String? {
        switch self {
        case .attach,.references: return nil
        case .compare: return "对比这些实验，先检查条件是否可比，再找出最值得复测的差异。"
        case .literature: return "在关联文献中核对这个判断，列出支持和反对的证据，标明原文页码。"
        case .tool: return "帮我创建一个可复用的分析工具，用附件验证并运行。需要分析的是"
        case .chart: return "用选中的数据绘图，标出单位和关键差异。横轴和纵轴分别是"
        }
    }
    static func matches(_ draft:String,hasReferences:Bool)->[Self] {
        guard draft.first=="/",draft.count<=20,draft.dropFirst().allSatisfy({$0.isLetter}) else{return []}
        let query=String(draft.dropFirst())
        return allCases.filter { shortcut in
            (shortcut != .references || hasReferences) &&
            (query.isEmpty || shortcut.rawValue.hasPrefix(query.lowercased()) || L(shortcut.name).localizedCaseInsensitiveContains(query))
        }
    }
    @MainActor func begin(_ m:WorkspaceModel) {
        switch self {
        case .attach: m.chooseWorkflowChatFiles()
        case .references: m.openReferences()
        default:
            guard let template,m.draft.isEmpty else{return}
            m.draft=L(template)
            m.draftChanged()
            NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)
        }
    }
}

struct ComparisonExampleButton: View {
    @EnvironmentObject private var m: WorkspaceModel

    var body: some View {
        Button(L("试用示例数据"), systemImage: "chart.xyaxis.line") { m.startComparisonExample() }
            .help(L("用样例判断两组循环数据能否比较"))
            .accessibilityLabel(L("用样例判断两组循环数据能否比较"))
            .accessibilityIdentifier("chat.example.comparison")
            .disabled(m.interactionBusy || m.navigating)
    }
}

struct ChatComposerNotices:View {
    @EnvironmentObject private var m:WorkspaceModel
    private var resumable: Bool {
        m.workspace.object("agentRun")["canResume"] as? Bool == true &&
        m.workspace.object("pendingApproval").isEmpty && m.workspace.object("marketAgent").isEmpty &&
        m.workspace.string("workflowArtifactFocus").isEmpty && !m.teamEnabled &&
        m.focusMode == "chat" && !m.currentChatRunning
    }
    private var readyToResume: Bool {
        resumable && !m.selectedID.isEmpty && m.modelReady && !m.busy && !m.navigating &&
        !m.savingModelOptions && !m.supplementSending && !m.importingImages.contains(m.selectedID) &&
        !m.editingPreviousPrompt && m.draft.isEmpty && m.selectedReferences.isEmpty && m.figurePreview.isEmpty
    }
    private func resume() {
        // Use the same send path as a typed continuation. Never replace a draft or attach a new selection.
        guard readyToResume else { return }
        m.draft = "继续"
        m.send()
    }
    private var needsConnectionNotice:Bool {
        guard !(m.teamEnabled ? m.teamModelsReady : m.modelReady), !m.currentChatRunning, !m.canSendDraft else { return false }
        let localContext = !m.workspace.object("marketAgent").isEmpty || m.focusedWorkflowResult != nil
        return !localContext || !m.draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
    }
    var body:some View {
        if m.editingPreviousPrompt {
            HStack(spacing:8) {
                Text(L("正在编辑旧消息，发送时会保留原对话并创建分支"))
                Spacer(minLength:4)
                Button(L("取消编辑"),action:m.cancelPromptEdit).buttonStyle(.plain).foregroundStyle(Ink.accent)
            }.font(.caption).foregroundStyle(Ink.muted).padding(.horizontal,10)
        }
        if !m.currentChatRunning && (resumable || m.recoverablePrompt != nil) {
            HStack(spacing: 10) {
                Label(L(resumable ? "上次任务未完成" : "上次发送未完成"), systemImage: "pause.circle").foregroundStyle(Ink.muted)
                Spacer(minLength: 2)
                if m.recoverablePrompt != nil {
                    Button(L("找回指令与附件"), action: m.recoverPrompt).buttonStyle(.plain).foregroundStyle(Ink.accent)
                }
                if resumable {
                    Button(action: resume) {
                        Label(L("继续执行"), systemImage: "play.fill")
                            .font(.system(size: 12, weight: .medium)).fixedSize()
                            .padding(.horizontal, 10).padding(.vertical, 5).background(Ink.soft, in: Capsule())
                    }
                    .buttonStyle(.plain).foregroundStyle(Ink.accent).disabled(!readyToResume)
                    .accessibilityIdentifier("chat.resume")
                }
            }.font(.system(size: 12)).padding(.horizontal, 10).padding(.bottom, 3)
        }
        if m.importingImages.contains(m.selectedID) {
            Label(L("正在添加附件…"),systemImage:"paperclip").font(.caption).foregroundStyle(Ink.muted).padding(.horizontal,10)
        }
        if needsConnectionNotice && (m.offline || !m.draftNeedsVisionModel) {
            HStack(spacing:8) {
                Label(L(m.offline ? (m.literatureOnline ? "仅文献联网 · 可编辑草稿" : "离线模式 · 可编辑草稿"):(m.providerID=="chatgpt" ? "登录 ChatGPT 后可发送" : m.settings.object("commercial").string("channel")=="managed" ? "连接 Nexo 平台后可发送" : "连接模型后即可发送")),
                      systemImage:m.offline ? "wifi.slash":"key.horizontal")
                    .foregroundStyle(Ink.muted)
                Spacer(minLength:4)
                Button(L("模型设置")){m.showingSettings=true}.buttonStyle(.plain).foregroundStyle(Ink.accent)
            }.font(.caption).padding(.horizontal,10).padding(.vertical,3)
        } else if m.draftNeedsVisionModel {
            HStack(spacing:8) {
                Label(String(format:L("%@ 不支持读图"),m.modelTitle),systemImage:"photo.badge.exclamationmark")
                Spacer(minLength:4)
                if !m.runningChats.isEmpty {
                    Text(L("任务结束后可切换"))
                } else if m.configuredVisionModels.isEmpty {
                    Button(L("模型设置")){m.showingSettings=true}.buttonStyle(.plain).foregroundStyle(Ink.accent)
                } else {
                    Menu(L("选择读图模型")) {
                        ForEach(m.configuredVisionModels) { item in
                            Button(item.title){m.chooseModelOptions(model:item.id)}
                        }
                    }.menuStyle(.borderlessButton).fixedSize().foregroundStyle(Ink.accent).disabled(m.busy || m.savingModelOptions)
                }
            }.font(.caption).foregroundStyle(Ink.muted).padding(.horizontal,10).padding(.vertical,3)
        }
    }
}
