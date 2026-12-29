# Android 设备回归与 iOS 对照

在独立 Android 模拟器上运行。建议覆盖最低支持的 API 26 和目标 API 35。
使用 JDK 17、Gradle 8.11.1 和 SDK 35，在 mobile/android 下构建两个 APK。
请检出完整仓库。构建时会从 resources/brand/Nexo.png 生成启动图标资源，与 iOS 复用同一份图稿。

~~~sh
gradle :app:assembleDebug :app:assembleDebugAndroidTest :app:lintDebug
adb devices -l
adb -s <模拟器序列号> install -r -t app/build/outputs/apk/debug/app-debug.apk
adb -s <模拟器序列号> install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s <模拟器序列号> shell am instrument -w org.nexo.field.test/androidx.test.runner.AndroidJUnitRunner
~~~

将命令中的占位符换成同一台测试模拟器的序列号。每个用例单独创建并清理一个 SQLite 文件。
测试直接注入合成的桌面建议和内存中的 ClipData，不读取系统剪贴板。实际启动、重启、复制和系统分享菜单需另做交互验证。
最近任务需分别从记录详情、放弃修改对话框和系统桌面进入，核对预览不显示正文，返回可继续编辑原草稿。

## 跨设备核对

iOS 对照使用 [c3442628066d18386058e86dfa005cd53a1ccf85](https://github.com/wqtscu/Nexo/commit/c3442628066d18386058e86dfa005cd53a1ccf85) 的源码和测试。
Android 的设备测试见 [FieldJournalTest.kt](../app/src/androidTest/java/org/nexo/field/FieldJournalTest.kt)。

| 场景 | 两端预期 | iOS 核对入口 |
| --- | --- | --- |
| 编辑与版本 | 只改标题或项目首尾空白时不可保存，返回无需确认。正文改动仍可保存，旧草稿不能覆盖新版本 | RecordEditor.swift、FieldRecord.swift、Notebook.swift |
| 切换模板与项目 | 提示不进入正文。继续记录继承项目，选择已有项目保留其他输入。项目栏按下一步进入观察 | RecordEditor.swift、Projects.swift |
| 项目新建 | 空列表和已有项目都按实际保存的项目打开详情，清除待跟进筛选。返回可见所属分组。空项目与名为“未归档”的项目独立 | Projects.swift、FieldJournalTests.swift |
| 导入与检索 | 标题取首行前 48 个字符，保留组合表情和原文。现场新建后回到时间线。项目按名称搜索并展示全组数量和最近标题 | FieldRecord.swift、Projects.swift、Journal.swift |
| 待跟进 | 优先显示下一步。左滑露出操作，点按才更改状态。复核后回到筛选列表 | Journal.swift、RecordPreview.swift |
| 桌面交接 | 核对原文和问题。超过 6000 个 UTF-16 单元时禁用带问题的复制和分享，允许仅分享完整记录 | RecordPreview.swift |
| 已复核记录收到建议 | 展开核对原文，确认后只追加下一步，保留复核状态并打开原记录。拒绝过期和重复建议 | RecordEditor.swift、FieldJournalTests.swift |

### 两台设备分别复测

1. 创建标题为 Clamp、项目为 Pilot B7 的记录，标为已复核，再生成一份匹配该版本的桌面建议。
2. 仅在项目末尾加空格，确认保存不可用后取消。进入跟进，粘贴原建议。
3. 确认追加后，检查编辑页关闭、原记录打开、复核状态保留。重新读取，确认下一步只追加一次。返回跟进后列表不显示这条已复核记录。
4. 在项目内选择继续记录，更改项目后保存。返回一次应进入更改后的项目，再返回进入项目列表。

Android 对应 reviewedReplyAfterCancelledTrimOpensDetailAndSurvivesReload 和 ordinaryImportReturnsToTimelineAndProjectCreationUsesFinalName。
iOS 请在对应提交上单独执行 FieldJournalTests。若第 3 步超时，分别核对确认按钮是否消失、详情是否出现和重启后的内容。
