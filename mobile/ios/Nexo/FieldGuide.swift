import SwiftUI

struct GuideButton: View {
    @State private var presented = false
    var body: some View {
        Button { presented = true } label: {
            Label("使用帮助", systemImage: "questionmark.circle")
        }
        .accessibilityIdentifier("field.help")
        .sheet(isPresented: $presented) { FieldGuide() }
    }
}

struct FieldGuide: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    VStack(alignment: .leading, spacing: 7) {
                        Text("示例 · A17").font(.subheadline.weight(.semibold)).foregroundStyle(Color.lagoon)
                        Text("换了夹具，容量就下降了？").font(.title.bold())
                            .accessibilityAddTraits(.isHeader)
                        Text("以下是虚构示例，不会写入你的记录。").font(.footnote).foregroundStyle(.secondary)
                    }
                    step("iphone", "在手机上记下现场", "先写一句标题，其他内容可以稍后补。也可以从「导入文字」粘贴获准使用的笔记或转写稿。")
                    VStack(alignment: .leading, spacing: 14) {
                        Text("更换夹具后首圈容量下降").font(.headline)
                        RecordSection("观察", text: "A17 批次换夹具后，首圈容量下降 8%。")
                        RecordSection("判断依据", text: "同批次未换夹具的工位读数稳定，可能与接触有关。")
                        RecordSection("下一步", text: "调取各工位换夹具前后的测试数据。")
                    }
                    .padding(18).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.lagoon.opacity(0.07), in: RoundedRectangle(cornerRadius: 18))
                    step("desktopcomputer", "带回桌面核查", "在详情点「请桌面核查」，复制记录和问题到电脑上的 Nexo 新对话。附上原始数据，问题可以在记录外改写。")
                    Text("“按工位分层后，差异还在吗？什么结果会推翻夹具假设？”")
                        .font(.headline).foregroundStyle(Color.lagoon)
                    step("arrow.uturn.backward.circle", "把建议带回手机", "在桌面回复下选「复制到手机」，传回这台设备。在「跟进」粘贴整段建议，核对来源和原文后再确认追加。")
                    RecordSection("示例追加到「下一步」", text: "比较同一工位更换前后的接触电阻，并保留没换夹具的对照。")
                    Divider()
                    Text("「项目」按项目或批次名称归组。「已复核」只表示看过记录。手机只在本机保存，不自动备份或同步。分享前请核对接收人。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                .lineSpacing(3).foregroundStyle(Color.ink)
                .frame(maxWidth: 620, alignment: .leading).padding(22).frame(maxWidth: .infinity)
            }
            .background(Color.paper.ignoresSafeArea())
            .navigationTitle("交接示例").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
        }
    }

    private func step(_ icon: String, _ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(title, systemImage: icon).font(.title3.bold()).accessibilityAddTraits(.isHeader)
            Text(detail).font(.callout)
        }
    }
}
