import SwiftUI

struct ChatGPTConnectionSettings: View {
    @EnvironmentObject private var model: WorkspaceModel
    @State private var working = false
    @State private var feedback = ""

    private var state: [String: Any] { model.settings.object("chatGPT") }
    private var accounts: [Entry] { state.objects("accounts").map { Entry(raw: $0) } }
    private var account: Entry? { accounts.first { $0.id == state.string("activeID") } }
    private var waiting: Bool { state["waiting"] as? Bool == true }
    private var connected: Bool { account?.raw["connected"] as? Bool == true }
    private var unavailable: Bool { state["available"] as? Bool == false }
    private var models: [Entry] {
        model.modelChoices.filter { $0.raw.string("provider") == "chatgpt" && $0.raw["unavailable"] as? Bool != true }
    }
    private var disabled: Bool { working || waiting || model.savingModelOptions || model.settingsWorking || !model.runningChats.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Divider()
            if !connected {
                Text(L("在浏览器登录并授权后，Nexo 的模型请求计入你的 ChatGPT 套餐。"))
                    .font(.callout).foregroundStyle(Ink.muted)
            }
            if !accounts.isEmpty {
                HStack {
                    if accounts.count == 1, let row = account {
                        Label(accountName(row), systemImage: "person.crop.circle")
                            .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    } else {
                        Picker(L("ChatGPT 账户"), selection: Binding(get: { state.string("activeID") }, set: { id in
                            perform("chatGPTSelect", ["id": id])
                        })) {
                            if account == nil { Text(L("选择账户")).tag("") }
                            ForEach(accounts) { row in Text(accountName(row)).tag(row.id) }
                        }.disabled(disabled)
                    }
                    Spacer()
                    if let row = account {
                        Menu {
                            if connected {
                                Button(L("刷新模型")) { perform("chatGPTModels") }.disabled(model.offline)
                            }
                            Button(L("连接另一个账户")) { perform("chatGPTLogin") }.disabled(model.offline || unavailable)
                            if connected || row.raw["signedIn"] as? Bool == true {
                                Divider()
                                Button(L("退出此账户"), role: .destructive) { perform("chatGPTLogout", ["id": row.id]) }
                            }
                        } label: {
                            Image(systemName: "ellipsis.circle").font(.title3)
                        }
                        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                        .accessibilityLabel(L("更多操作")).disabled(disabled)
                    }
                }
            }

            if waiting {
                HStack {
                    ProgressView().controlSize(.small)
                    Text(L("请在浏览器完成登录授权")).font(.callout)
                    Spacer()
                    Button(L("取消")) { perform("chatGPTCancel") }.disabled(working)
                }
            } else if let row = account {
                accountActions(row)
            } else {
                Button(L("使用 ChatGPT 登录")) { perform("chatGPTLogin") }
                    .buttonStyle(StudioButton(primary: true)).disabled(disabled || model.offline || unavailable)
                    .accessibilityIdentifier("settings.chatgpt-login")
            }
            if model.offline {
                Text(L("启用云端模型联网后可登录和使用额度。")).font(.caption).foregroundStyle(Ink.muted)
            }
            let status = feedback.isEmpty ? state.string("notice") : feedback
            if working {
                ProgressView().controlSize(.small)
            } else if !status.isEmpty {
                Text(status).font(.caption).foregroundStyle(Ink.muted).textSelection(.enabled)
            }
        }
            .onChange(of: model.model) { _, _ in feedback = "" }
            .onChange(of: state.string("activeID")) { _, _ in feedback = "" }
            .accessibilityIdentifier("settings.chatgpt-connection")
            .task(id: waiting) {
                guard waiting else { return }
                while !Task.isCancelled && waiting {
                    do {
                        try await Task.sleep(for: .milliseconds(650))
                        let latest = try await model.call("settingsGet", timeout: 6)
                        if !Task.isCancelled { model.settings = latest }
                    } catch { return }
                }
            }
    }

    private func accountName(_ row: Entry) -> String {
        let email = row.raw.string("email")
        if email.isEmpty { return row.raw.string("label") }
        return accounts.count > 1 ? email + " · " + row.raw.string("label") : email
    }

    @ViewBuilder private func accountActions(_ row: Entry) -> some View {
        if connected {
            if !models.isEmpty {
                Picker(L("模型"), selection: Binding(get: { model.model }, set: { model.chooseModelOptions(model: $0) })) {
                    if !models.contains(where: { $0.id == model.model }) { Text(L("选择 ChatGPT 模型")).tag(model.model) }
                    ForEach(models) { entry in Text(entry.title).tag(entry.id) }
                }.disabled(disabled || model.offline)
            }
            HStack(spacing: 14) {
                if models.isEmpty || state["limited"] as? Bool == true {
                    Button(models.isEmpty ? L("读取可用模型") : L("重新检查连接")) { perform("chatGPTModels") }
                        .disabled(disabled || model.offline)
                } else {
                    Button(L("测试连接")) { test() }
                        .disabled(disabled || model.offline || !models.contains(where: { $0.id == model.model }))
                        .help(L("测试连接会产生一次少量模型用量。"))
                        .accessibilityIdentifier("settings.chatgpt-test")
                }
                Link(L("查看用量"), destination: URL(string: "https://chatgpt.com/settings/usage")!)
            }
        } else {
            Button(L("重新登录并授权额度")) { perform("chatGPTLogin", ["id": row.id, "consent": true]) }
                .buttonStyle(StudioButton(primary: true)).disabled(disabled || model.offline || unavailable)
        }
    }

    private func perform(_ method: String, _ arguments: [String: Any] = [:]) {
        guard !working else { return }
        working = true
        feedback = ""
        Task {
            defer { working = false }
            do { model.settings = try await model.call(method, arguments, timeout: 48) }
            catch { feedback = error.localizedDescription }
        }
    }

    private func test() {
        guard !working else { return }
        working = true
        feedback = ""
        Task {
            defer { working = false }
            do {
                _ = try await model.call("settingsTest", timeout: 95)
                feedback = L("套餐连接已验证")
            } catch { feedback = error.localizedDescription }
            if let latest = try? await model.call("settingsGet", timeout: 6) { model.settings = latest }
        }
    }
}
