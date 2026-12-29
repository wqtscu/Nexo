# Android 设备回归与 iOS 对照

在独立 Android 模拟器上运行。建议覆盖最低支持的 API 26 和目标 API 35。
使用 JDK 17、Gradle 8.11.1 和 SDK 35，在 mobile/android 下构建两个 APK。

~~~sh
gradle :app:assembleDebug :app:assembleDebugAndroidTest :app:lintDebug
adb devices -l
adb -s <模拟器序列号> install -r -t app/build/outputs/apk/debug/app-debug.apk
adb -s <模拟器序列号> install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s <模拟器序列号> shell am instrument -w org.nexo.field.test/androidx.test.runner.AndroidJUnitRunner
~~~

将命令中的占位符换成同一台测试模拟器的序列号。每个用例单独创建并清理一个 SQLite 文件。
测试直接注入合成的桌面建议，不读取剪贴板。实际启动、重启、复制和系统分享菜单需另做交互验证。

## 跨设备核对

iOS 参考提交为 0fa35565963c44b960d389c0b7ab5b52be56d3fd。以下对照以该版源码为准。
Android 的设备测试见 [FieldJournalTest.kt](../app/src/androidTest/java/org/nexo/field/FieldJournalTest.kt)。

| 场景 | 两端预期 | iOS 核对入口 |
| --- | --- | --- |
| 未改动的记录 | 保存不可用。原桌面建议仍能匹配该版本 | RecordEditor.swift、FieldRecord.swift、Notebook.swift |
| 切换模板与项目 | 提示不进入正文。继续记录继承项目，选择已有项目保留其他输入 | RecordEditor.swift、Projects.swift |
| 导入与检索 | 标题取首行前 48 个字符，保留组合表情和原文。项目列表按名称搜索并展示全组数量和最近标题 | FieldRecord.swift、Projects.swift |
| 待跟进 | 先看下一步。确认复核后回到筛选列表 | RecordPreview.swift |
| 桌面交接 | 核对原文和问题。超过 6000 个 UTF-16 单元时禁用带问题的复制和分享，允许仅分享完整记录 | RecordPreview.swift |
| 已复核记录收到建议 | 展开核对原文，确认后只追加下一步，保留复核状态并打开原记录。拒绝过期和重复建议 | RecordEditor.swift、FieldJournalTests.swift |

### iOS 设备待复测

1. 创建标题为 Clamp、项目为 Pilot B7 的记录，保留分享原文和一份匹配的桌面建议。
2. 进入编辑，只在标题或项目名两端加空格。预期保存不可用，返回无需放弃确认，原建议仍然有效。
3. 再修改观察正文并保存。预期更新时间推进，旧建议失效。

参考版本的 RecordDraft.changed 直接比较输入，entryForSave() 随后才清理首尾空白。
Notebook.save 会推进版本。请在 iOS 当前分支上验证第 2 步，避免只改空白导致建议过期。
Android 8.0 的数据库接口和启动主题兼容问题只涉及 Android。iOS 的 Notebook 使用独立的 JSON 存储。
