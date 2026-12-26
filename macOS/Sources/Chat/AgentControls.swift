import SwiftUI

struct TaskAccessSummary: View {
    @EnvironmentObject private var m:WorkspaceModel
    @State private var expanded=false
    private var sources:[String] {
        let workspace=m.workspace
        let labels=[workspace.string("researchProjectName"),workspace.string("literatureProjectName"),
                    workspace.object("databaseContext").object("snapshot").object("dataset").string("title"),
                    workspace.object("marketAgent").string("title")]
        let folders=workspace.objects("agentFolders").map{$0.string("name")}
        let files=m.selectedReferences.map{$0.raw.string("filename",$0.title)}
        return (labels+folders+files).filter{!$0.isEmpty}
    }
    private var destination:String {
        if m.offline {return "离线模式"}
        if m.teamEnabled {return "按团队模型分发"}
        return (m.providers.first(where:{$0.id==m.providerID})?.title ?? m.providerID)+" · "+m.modelTitle
    }
    var body:some View {
        let local=sources.isEmpty ? "本聊天" : sources.joined(separator:"、")
        let summary=m.permissionTitle+" · "+destination+" · "+local
        DisclosureGroup(isExpanded:$expanded){
            VStack(alignment:.leading,spacing:4){
                Text("已选资料与授权目录 · "+local)
                if !m.offline {Text("调用模型时可能发送提问、相关历史、数据片段与图片。已发送内容无法撤回。")}
                Text(m.agentPermission=="workspace" ? "可在工作区生成结果。检索文献时可能联网并保存开放全文。可从「＋ → Agent」切换为修改前确认或只读分析。" :
                     m.agentPermission=="confirm" ? "工作区修改前请求确认。只读检索仍可能联系服务商。" : "只读分析。不会因本次请求扩大已授权目录。")
                Text("上方列出当前范围。按指令匹配的本地来源见本轮详情。")
            }.frame(maxWidth:.infinity,alignment:.leading).fixedSize(horizontal:false,vertical:true)
        }label:{
            Label(summary,systemImage:"lock.shield").lineLimit(1).truncationMode(.middle).help("查看当前访问范围与模型传输说明")
        }.font(.caption).foregroundStyle(Ink.muted).padding(.horizontal,12)
        .accessibilityIdentifier("chat.task.scope")
    }
}

struct ChatAgentOptions:View {
    @EnvironmentObject private var m:WorkspaceModel
    var allowsTeam=true
    var allowsPermissions=true
    @Binding var editingTeam: Bool
    private var teamTitle:String {
        m.teamEnabled ? L("Agent 团队")+" · "+String(m.workspace.object("teamConfig").objects("nodes").count):L("Agent 团队")
    }

    var body:some View {
        Menu("Agent", systemImage: "slider.horizontal.3") {
            if allowsPermissions {
                Section(L("Agent 权限")) {
                    ForEach(m.permissionProfiles.map{Entry(raw:$0)}){p in
                        Button{m.setAgentPermission(p.id)}label:{
                            if m.agentPermission==p.id {Label(L(p.title),systemImage:"checkmark")}
                            else{Text(L(p.title))}
                        }.disabled(m.interactionBusy)
                    }
                    Text(L("仅作用于当前聊天；文件夹授权范围保持不变"))
                }
            }
            if allowsTeam {
                Button {editingTeam=true}label:{Label(teamTitle,systemImage:"person.2")}
                    .accessibilityIdentifier("chat.team.configure")
            }
        }
        .accessibilityIdentifier("chat.agent.options")
        .accessibilityLabel("Agent · "+m.permissionTitle)
    }
}

struct ContextCapacityControl:View {
    @EnvironmentObject var m:WorkspaceModel
    var inMenu = false
    private var usage:[String:Any]{m.workspace.object("contextUsage")}
    private var capacity:Double{max(1,(usage["capacity"] as? NSNumber)?.doubleValue ?? Double(m.modelChoices.first{$0.id==m.model}?.raw.int("contextWindow") ?? 1))}
    private var used:Double{(usage["usedTokens"] as? NSNumber)?.doubleValue ?? 0}
    private var ratio:Double{min(1,max(0,used/capacity))}
    private func count(_ value:Double)->String{value>=1000 ? String(format:"%.1fk",value/1000):String(format:"%.0f",value)}
    private var measured:Bool{usage.string("basis")=="reported" && usage.string("model")==m.model}
    private var details: [String] {
        let percent = Int((ratio * 100).rounded())
        return [String(format:L("已用 %d%% · 剩余 %d%%"),percent,100 - percent),
                "\(count(used)) / \(count(capacity)) tokens",
                L(measured ? "最近一次请求 · 接口实测":"当前会话 · 本地估算")]
    }
    var body:some View {
        if used > 0 && capacity > 1 {
            if inMenu {
                Section(L("上下文窗口")) {
                    ForEach(details,id: \.self) { line in
                        Text(verbatim:line)
                    }
                }
            } else if ratio >= 0.85 {
                let description = ([L("上下文窗口")] + details).joined(separator:"\n")
                ZStack {
                    Circle().stroke(Ink.muted.opacity(0.22),lineWidth:2)
                    Circle().trim(from:0,to:ratio)
                        .stroke(Color.orange,style:StrokeStyle(lineWidth:2,lineCap:.round))
                        .rotationEffect(.degrees(-90))
                }.frame(width:12,height:12).padding(5)
                    .help(description).accessibilityElement(children:.ignore).accessibilityLabel(description)
            }
        }
    }
}

struct AgentApprovalCard:View {
    @EnvironmentObject var m:WorkspaceModel
    @State private var showCode=false
    private var approval:[String:Any]{m.workspace.object("pendingApproval")}
    var body:some View {
        VStack(alignment:.leading,spacing:10){
            Label(String(format:L("确认：%@"),approval.string("title")),systemImage:"shield.lefthalf.filled").font(.headline)
            if !approval.string("detail").isEmpty{ScrollView{MarkdownReply(text:approval.string("detail"))}.frame(maxHeight:approval["singleDecision"] as? Bool == true ? 150:50)}
            Text(approval.string("scope")).font(.caption).foregroundStyle(Ink.muted)
            if !approval.string("code").isEmpty{DisclosureGroup(L("查看绘图脚本"),isExpanded:$showCode){ScrollView{Text(approval.string("code")).font(.system(size:10,design:.monospaced)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)}.frame(height:150)}}
            HStack{Button(L("暂不应用")){m.answerApproval("deny")};Spacer();if approval["singleDecision"] as? Bool != true {Button(L("本任务允许修改")){m.answerApproval("allow_run")}};Button(L("同意并应用")){m.answerApproval("allow_once")}.buttonStyle(StudioButton(primary:true))}.font(.callout)
        }.padding(14).background(Ink.surface,in:RoundedRectangle(cornerRadius:12)).overlay(RoundedRectangle(cornerRadius:12).stroke(Ink.line))
    }
}
