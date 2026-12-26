import SwiftUI

struct ManagedConnectionSettings: View {
    @EnvironmentObject private var m: WorkspaceModel
    @State private var token = ""
    @State private var account: [String:Any] = [:]
    @State private var working = false
    @State private var feedback = ""
    private var service: [String:Any] { m.settings.object("commercial") }
    private var available: Bool { service["managedAvailable"] as? Bool == true }
    private var connected: Bool { service["connected"] as? Bool == true }
    private var active: Bool { service.string("channel") == "managed" }
    private var modelIDs: [String] { service["modelIDs"] as? [String] ?? [] }

    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            if available {
                if !connected {
                    SecureField("Nexo 账户凭证",text:$token).textFieldStyle(.roundedBorder)
                    Button("连接账户") { connect() }.disabled(token.isEmpty || m.offline)
                } else {
                    HStack {
                        if active {
                            Label("正在使用 Nexo 平台 API",systemImage:"checkmark.circle")
                        } else {
                            Button("使用 Nexo 平台 API") { activate() }.buttonStyle(StudioButton(primary:true))
                        }
                        Spacer()
                        Button("刷新用量") { loadAccount() }.buttonStyle(.link).disabled(m.offline)
                        Button("断开") { disconnect() }.buttonStyle(.link)
                    }
                    if let remaining = account["remainingMilliCredits"] as? NSNumber {
                        Text("可用 \((remaining.doubleValue/1000).formatted()) Nexo Token")
                    }
                    if let used = account["spentMilliCredits"] as? NSNumber {
                        Text("已用 \((used.doubleValue/1000).formatted()) Nexo Token").foregroundStyle(Ink.muted)
                    }
                    if let held = account["heldMilliCredits"] as? NSNumber, held.doubleValue > 0 {
                        Text("预留待结算 \((held.doubleValue/1000).formatted()) Nexo Token").foregroundStyle(Ink.muted)
                    }
                    let records=account.objects("models")
                    if !records.isEmpty {
                        DisclosureGroup("模型用量") {
                            Grid(alignment:.leading,horizontalSpacing:12,verticalSpacing:5) {
                                GridRow { Text("模型"); Text("总输入"); Text("其中命中"); Text("输出"); Text("Nexo Token") }
                                ForEach(records.indices,id:\.self) { index in
                                    let row=records[index]
                                    GridRow {
                                        Text(m.modelChoices.first{$0.id==row.string("model")}?.title ?? row.string("model"))
                                        Text(Int(row.double("inputTokens")).formatted())
                                        Text(Int(row.double("cachedTokens")).formatted())
                                        Text(Int(row.double("outputTokens")).formatted())
                                        Text((row.double("chargedMilliCredits")/1000).formatted())
                                    }
                                }
                            }.font(.caption).monospacedDigit()
                        }
                    }
                }
                rates
            } else { Text(L("此安装尚未连接平台服务")).foregroundStyle(Ink.muted) }
            if active && !connected {
                Button(L("改用自己的 API Key")) {
                    run {
                        _ = try await m.call("commercialSetChannel",["channel":"byok"])
                        m.credentialProvider=m.providerID
                        m.settings=try await m.call("settingsGet")
                    }
                }.accessibilityIdentifier("settings.leaveManaged")
            }
            if !feedback.isEmpty { Text(feedback).font(.caption).foregroundStyle(Ink.muted) }
        }
        .disabled(working || !m.runningChats.isEmpty)
        .onChange(of: connected && !m.offline, initial: true) { _, canLoad in
            if canLoad { loadAccount() } else { account=[:] }
        }
    }

    private var rates: some View {
        DisclosureGroup("Nexo Token 费率") {
            VStack(alignment:.leading,spacing:6) {
                Text("100 万 Nexo Token = ¥1 · 模型用量按官价加 10% 折算")
                Grid(alignment:.leading,horizontalSpacing:12,verticalSpacing:5) {
                    GridRow {
                        Text("每 1,000 模型 Token"); Text("未命中输入"); Text("缓存命中"); Text("输出")
                    }.foregroundStyle(Ink.muted)
                    ForEach(modelIDs,id:\.self) { id in
                        let rate=service.object("rates").object(id)
                        GridRow {
                            Text(m.modelChoices.first{$0.id==id}?.title ?? id)
                            Text("\(Int(rate.double("input")))")
                            Text("\(Int(rate.double("cached")))")
                            Text("\(Int(rate.double("output")))")
                        }
                    }
                }.monospacedDigit()
                Text("DeepSeek 表中为空闲价，工作日北京时间 9–12 时、14–18 时按两倍计，节假日享空闲价。千问自动缓存命中由平台承担。")
                    .foregroundStyle(Ink.muted)
            }.font(.caption).padding(.top,5)
        }
    }
    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard !working else {return}
        working=true; feedback=""
        Task { @MainActor in
            defer {working=false}
            do { try await action() } catch { feedback=error.localizedDescription }
        }
    }
    private func connect() {
        run {
            let updated = try await m.call("commercialCredentialLoad",["token":token,"verify":true])
            m.settings=updated
            try await KeyStore.saveAsync(token,provider:service.string("credentialID"))
            token=""
            account=try await m.call("commercialStatus").object("account")
        }
    }
    private func activate() {
        run {
            _ = try await m.call("commercialSetChannel",["channel":"managed"])
            m.settings=try await m.call("settingsGet")
            m.model=m.settings.string("model")
            m.reasoningEffort=m.settings.string("reasoningEffort","none")
            account=try await m.call("commercialStatus").object("account")
        }
    }
    private func loadAccount() {
        guard !m.offline else {feedback="请先启用云端模型联网";return}
        run {account=try await m.call("commercialStatus").object("account")}
    }
    private func disconnect() {
        run {
            try await KeyStore.deleteAsync(provider:service.string("credentialID"))
            _ = try await m.call("commercialSetChannel",["channel":"byok"])
            m.settings=try await m.call("commercialCredentialLoad")
            account=[:];token=""
        }
    }
}
