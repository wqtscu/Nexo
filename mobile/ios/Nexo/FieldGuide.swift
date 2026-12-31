import SwiftUI

struct FieldGuide: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("换了夹具，容量就下降了？").font(.title.bold())
                            .accessibilityAddTraits(.isHeader)
                        Text("虚构示例，不会写入你的记录。").font(.footnote).foregroundStyle(.secondary)
                    }
                    step("iphone", "先记下变化", "在首页写一句观察，点向上箭头保存。打开记录后，可以顺着本机提示补充判断依据。")
                    Text("A17 批次换了夹具，首圈容量下降了 8%。")
                        .padding(.horizontal, 16).padding(.vertical, 12)
                        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 22))
                        .padding(.leading, 36).frame(maxWidth: .infinity, alignment: .trailing)
                    RecordSection("判断依据", text: "同批次没换夹具的工位读数稳定。我怀疑是接触条件变了。")
                    Divider()
                    step("desktopcomputer", "请桌面核查", "在记录中点「请桌面核查」，选择「设计验证」。预览后复制到电脑上的新对话，再附上各工位的测试数据。")
                    Text("怎样区分夹具接触和工位本身的影响？")
                        .font(.headline)
                    Divider()
                    step("arrow.uturn.backward", "把建议带回手机", "在电脑的回复下选「复制到手机」。传回原手机后，在「待跟进」里粘贴，或从首页「＋」选择「粘贴桌面回复」。核对来源和原记录，再确认追加。")
                    RecordSection("下一步", text: "比较同一工位更换夹具前后的接触电阻，保留没换夹具的对照。")
                    Label("记录只保存在本机，不自动备份或同步。分享前请核对内容和接收人。", systemImage: "lock")
                        .font(.footnote).foregroundStyle(.secondary)
                    DisclosureGroup("如何整理记录？") {
                        Text("填写相同的项目或批次，就能在「项目」中一起查看。「已复核」只表示看过这条记录，结论还需要证据支持。")
                            .font(.callout).foregroundStyle(.secondary).padding(.top, 8)
                    }
                }
                .lineSpacing(3)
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
            Text(detail).font(.callout).foregroundStyle(.secondary)
        }
    }
}
