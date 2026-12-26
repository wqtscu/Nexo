import Foundation

final class LocaleText {
    static let shared=LocaleText()
    static let languages=[("zh-Hans","简体中文"),("zh-Hant","繁體中文"),("en","English"),("ja","日本語"),("ko","한국어")]
    static let initialLanguage = Bundle.preferredLocalizations(
        from: languages.map { $0.0 }, forPreferences: Locale.preferredLanguages
    ).first ?? "zh-Hans"
    private let tables: [String: [String: String]]
    private var language = initialLanguage

    private init() {
        if let url = Bundle.main.url(forResource: "ui-locales", withExtension: "json"),
           let bytes = try? Data(contentsOf: url),
           let decoded = try? JSONDecoder().decode([String: [String: String]].self, from: bytes) {
            tables = decoded
        } else {
            tables = [:]
        }
    }

    func configure(language: String) {
        self.language = language
    }
    func text(_ key:String)->String {if language=="zh-Hans"{return key};return tables[language]?[key] ?? tables["en"]?[key] ?? key}
}
func L(_ text:String)->String {LocaleText.shared.text(text)}
func agentActivity(_ message:[String:Any])->String {
    let names=["inspect_file":"核查工作表与字段","read_plot_code":"读取已有图表脚本","read_database_context":"读取所选数据库背景","build_local_app":"创建并验证工具", "publish_local_app":"保存到 Tools",
               "run_installed_agent":"运行分析工具", "edit_workflow_result":"编辑分析结果", "import_workflow_table":"导入结果表格",
               "gather_hypothesis_evidence":"核对假设与证据", "manage_literature":"整理文献", "classify_literature":"整理文献",
               "import_files":"导入文件", "plot_batch":"绘制图表", "plot_battery_files":"绘制图表",
               "query_records":"查找实验记录","prepare_experiment":"准备下一实验建议", "read_record":"读取实验条件","load_record_data":"加载关联实验数据","search_literature":"检索相关文献","read_literature":"阅读文献原文","run_plot_code":"运行绘图脚本","create_plot_code":"编写绘图脚本","list_workspace":"查看工作区","search_files":"检索文件","read_file":"读取文件","import_file":"导入文件","inspect_data":"查看数据","view_image":"查看图片","analyze_data":"分析数据","plot":"绘制图表","get_plot_schema":"加载绘图规则","compose":"组图"]
    let tool=message["tool"] as? String ?? "",state=message["status"] as? String ?? "",text=message["text"] as? String ?? ""
    guard !tool.isEmpty else{return text}
    return L(names[tool] ?? "执行分析操作")+" · "+L(state=="completed" ? "已完成":state=="failed" ? "未完成":"正在处理")
}
