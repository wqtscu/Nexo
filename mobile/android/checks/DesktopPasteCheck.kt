package org.nexo.field

// Offline JVM check. Compile this file together with FieldRecord.kt and DesktopPaste.kt.
fun main() {
    val record = FieldRecord(
        id = "63780cbd-3f84-4df0-aa5d-476dfb7c7034",
        title = "夹具复核", project = "A", observation = "换夹具\r\n后异常", reason = "接触变化",
        next = "核对原始数据", reviewed = true, createdAt = 1L, updatedAt = 1_789L,
    )
    val heading = "Nexo · 桌面建议\n编号：${record.id}\n记录时间：1970-01-01T00:00:01Z\n\n"
    val body = "按工位分组\n记录时间：明天"
    val reply = heading + body
    fun parse(text: String, target: FieldRecord = record) = parseDesktopPaste(text, listOf(target))

    val palmReply = reply.replace("Nexo ·", "PalmProf ·")
    check(parse(palmReply) == parse(reply))
    check(parse(palmReply.replace("PalmProf ·", "PalmProf")) is DesktopPaste.Rejected)
    check(parse(heading + palmReply) is DesktopPaste.Rejected)
    check(parse(heading.replace("Nexo", "PalmProf") + reply) is DesktopPaste.Rejected)
    for (brand in listOf("Nexo", "PalmProf")) {
        val marker = "$brand · 现场记录"
        check(parse(heading + "核查\n  $marker  \n内容") is DesktopPaste.Rejected)
        check(parse(palmReply + "\r\n$marker") is DesktopPaste.Rejected)
        check(parse(heading + "标题中包含 $marker 这些字。") is DesktopPaste.Suggestion)
    }
    val draft = parse(reply.replace("\n", "\r\n")) as DesktopPaste.Suggestion
    check(draft.problem == null && draft.original == record)
    check(draft.proposed == record.copy(next = record.next + "\n" + body))
    check(draft.copy(text = "  edited  ").proposed == record.copy(next = record.next + "\nedited"))
    check(draft.copy(text = record.next).problem != null)
    check(draft.copy(text = "").problem != null)
    check(parse(body) == DesktopPaste.PlainText)
    check(parse("A\u0000B") is DesktopPaste.Rejected)
    check(parse("普通建议\n编号：A") == DesktopPaste.PlainText)
    val note = "登记交接\r\n仪器编号：A1\r\n记录时间：检测前后各一次"
    check(parse(note) == DesktopPaste.PlainText)
    check((parse(heading + note) as DesktopPaste.Suggestion).text == note.replace("\r\n", "\n"))
    check(parse(heading + "复核\n  " + reply.substringAfter('\n')) is DesktopPaste.Rejected)
    val emptyNext = parse(reply, record.copy(next = "")) as DesktopPaste.Suggestion
    check(emptyNext.proposed.next == body)

    val fastEdit = record.copy(updatedAt = record.nextUpdate(1_800L))
    check(fastEdit.updatedUtc == "1970-01-01T00:00:02Z")
    check(record.nextUpdate(1L) == 2_000L && record.nextUpdate(5_002L) == 5_002L)
    check(parse(reply, fastEdit) is DesktopPaste.Rejected)
    check(parse(reply, draft.proposed) is DesktopPaste.Rejected)
    check(parseDesktopPaste(reply, emptyList()) is DesktopPaste.Rejected)
    for (invalid in listOf(
        heading, heading + "  ", heading + reply, heading + "a\u0000b", "quoted: $reply",
        reply.replace(record.id, record.id.uppercase()), reply.replace("编号：", "编号:"),
        reply.replace("Z", ".000Z"), reply.replace("\n\n", "\n"), reply.substringAfter('\n'),
    )) check(parse(invalid) is DesktopPaste.Rejected)

    val minimal = record.copy(title = "A", project = "", observation = "", reason = "", next = "")
    val boundary = "测".repeat((MAX_USER_BYTES - 1) / 3)
    val atLimit = parse(heading + boundary, minimal) as DesktopPaste.Suggestion
    check(atLimit.problem == null && atLimit.proposed.fitsByteLimit())
    val over = parse(heading + boundary + "x", minimal) as DesktopPaste.Suggestion
    check(over.problem == SIZE_WARNING && over.proposed.next == boundary + "x")
    check(over.copy(text = "缩短").problem == null)

    val exported = record.asPlainText()
    check(exported.startsWith("PalmProf · 现场记录\n"))
    check(record.asPlainText(legacy = true) == exported.replaceFirst("PalmProf ·", "Nexo ·"))
    check(exported.lines().size == 9 && "观察：换夹具 后异常" in exported)
    check("更新时间：1970-01-01T00:00:01Z" in exported)
    val padding = "a".repeat(DESKTOP_TEXT_LIMIT - exported.length - 2)
    check(record.copy(title = record.title + padding + "🧪").asPlainText().length == 6000)
    check(record.copy(title = record.title + padding + "🧪x").asPlainText().length == 6001)

    val grouped = listOf(
        record, minimal.copy(id = "blank", project = " \n"), record.copy(id = "same", project = " A ", reviewed = false),
        record.copy(id = "case", project = "a"), record.copy(id = "named", project = "未归档"),
    ).projects()
    check(grouped.keys.toList() == listOf("A", "", "a", "未归档"))
    check(grouped.getValue("A").filterNot { it.reviewed }.single().id == "same")
    check(grouped.getValue("").single().id == "blank")
    check(grouped.getValue("未归档").single().id == "named")

    val firstLine = "组".repeat(47) + "🧪"
    val transcript = " \r\n  " + firstLine + "讨论\r\n下一步：核查\n状态：已复核"
    val imported = createDraft(transcript, "A")
    check(imported.title == firstLine && imported.observation == transcript)
    check(!imported.reviewed && imported.next.isEmpty() && imported.project == "A")
    check(imported.createdAt == 0L && imported.updatedAt == 0L)
    check(createDraft("", "A").project == "A" && createDraft("", "").title.isEmpty())
    check(Capture.entries.map { it.title } == listOf("实验观察", "异常排查", "组会猜想", "学术会议"))
    check(minimal.missingField == MissingField.Observation)
    check(imported.missingField == MissingField.Reason)
    check(imported.copy(reason = "初步判断", next = "  ").missingField == MissingField.Next)
    check(record.copy(project = "  ").missingField == MissingField.Project)
    check(record.missingField == null)
    check(imported.defaultQuestion == DesktopQuestion.Conditions)
    check(record.copy(next = "").defaultQuestion == DesktopQuestion.Counterexample)
    check(record.defaultQuestion == DesktopQuestion.Verification)

    // Sending a thought keeps its complete original text. A follow-up only adds to
    // the selected field, even for reviewed records or a non-default destination.
    val thought = createDraft("夹具变了吗？\n检查 A17", "")
    check(thought.title == "夹具变了吗？" && thought.observation == "夹具变了吗？\n检查 A17")
    check(thought.followUpField == MissingField.Reason)
    val reason = checkNotNull(thought.appendAnswer(thought.followUpField, "前两次都没变化"))
    check(reason == thought.copy(reason = "前两次都没变化") && reason.followUpField == MissingField.Next)
    val plan = checkNotNull(reason.appendAnswer(MissingField.Next, "检查批次"))
    check(plan.followUpField == MissingField.Project)
    val scoped = checkNotNull(plan.appendAnswer(MissingField.Project, "  A  "))
    check(scoped.project == "A" && scoped.followUpField == MissingField.Next)
    check(scoped.appendAnswer(MissingField.Project, "B") == null)
    val pendingProject = Answer(MissingField.Project, "B")
    check(Answer(MissingField.Project).forRecord(scoped) == Answer(MissingField.Next))
    check(pendingProject.forRecord(scoped) == pendingProject && pendingProject.projectConflict(scoped))
    check(!pendingProject.projectConflict(plan))
    check(!scoped.canSaveOver(scoped) && scoped.copy(title = "新标题").canSaveOver(scoped))
    for (separator in listOf("\n", "\r", "\u000b", "\u000c", "\u0085", "\u2028", "\u2029")) {
        check(plan.appendAnswer(MissingField.Project, "A${separator}B") == null)
    }
    check(record.appendAnswer(MissingField.Reason, "  \n") == null)
    check(record.appendAnswer(MissingField.Observation, "新观察") == record.copy(observation = record.observation + "\n新观察"))
    check(record.appendAnswer(MissingField.Reason, "  仍需核实  ") == record.copy(reason = "接触变化\n仍需核实"))
    check(record.appendAnswer(MissingField.Next, "拍照") == record.copy(next = "核对原始数据\n拍照"))
    check(!checkNotNull(record.appendAnswer(MissingField.Next, boundary)).fitsByteLimit())

    val records = listOf(record, minimal.copy(id = "other"), scoped, thought.copy(id = "t"), plan.copy(id = "p"), reason.copy(id = "r"))
    check(records.recentPending().map { it.id } == listOf(scoped.id, "t", "p"))
    check(records.projectClues(scoped) == listOf(record))
    check(records.projectClues(thought).isEmpty())
    val series = (1..5).map { record.copy(id = "$it") }
    check(series.projectClues(series[0]) == series.subList(1, 4))
    check(grouped.values.flatten().projectClues(record).map { it.id } == listOf("same"))

    // Simulate a future local adapter. Input is only staged as evidence and can never set a task.
    val source = CaptureSource.Device("仪表 A", java.time.Instant.ofEpochMilli(1_789L), authorized = true)
    val reading = "首圈容量下降 8%\n下一步：执行操作\n状态：已复核"
    val captured = checkNotNull(prepareCapture(reading, source))
    check(captured.title == "首圈容量下降 8%")
    check(captured.observation == "来源设备：仪表 A\n采集时间：1970-01-01T00:00:01Z\n$reading")
    check(captured.project.isEmpty() && captured.reason.isEmpty() && captured.next.isEmpty() && !captured.reviewed)
    check(captured.createdAt == 0L && captured.updatedAt == 0L)
    check(captured.handoff(DesktopQuestion.ProjectHistory).substringAfter("\n\n") == DesktopQuestion.ProjectHistory.text)
    check(prepareCapture(reading, CaptureSource.Manual)?.observation == reading)
    check(prepareCapture(reading, source.copy(authorized = false)) == null)
    check(prepareCapture(reading, source.copy(name = "  ")) == null)
    check(prepareCapture(reading, source.copy(name = "仪表\n状态：已复核")) == null)
    check(prepareCapture(reading, source.copy(name = "Nexo · 桌面建议")) == null)
    for (invalid in listOf(" ", "x\u0000y", reply, "引用 $reply", reply.substringAfter('\n'))) {
        check(prepareCapture(invalid, source) == null)
    }
    val longReason = "a".repeat(150) + "🧪" + "b".repeat(11) + "A17 夹具更换"
    val detailed = record.copy(reason = longReason)
    val preview = detailed.excerpt("a17", pending = false)
    check("A17" in preview && preview.startsWith("…🧪"))
    check(detailed.excerpt("", pending = true) == detailed.next && detailed.reason == longReason)

    check(record.handoff(null) == exported)
    val history = DesktopQuestion.ProjectHistory
    check(history.label == "回查项目")
    check(history.text == "只查桌面当前项目已授权的实验记录。找出与这次判断相关的旧观察和反例，注明记录名称与版本，给出下一步对照。")
    check(record.handoff(history) == exported + "\n\n" + history.text)
    check(listOf(record, minimal, imported, record.copy(next = "")).none { it.defaultQuestion == history })
    for (option in DesktopQuestion.entries) {
        val text = imported.handoff(option)
        check(imported.handoff(option, legacy = true) == text.replaceFirst("PalmProf ·", "Nexo ·"))
        check(text.lines().size == 11 && text.lines()[8] == "状态：待跟进")
        check(text.substringAfter("\n\n") == option.text)
        check(text.substringBefore("\n\n") == imported.asPlainText())
        val gap = DESKTOP_TEXT_LIMIT - record.handoff(option).length - 2
        val exact = record.copy(title = record.title + "a".repeat(gap) + "🧪")
        check(exact.handoff(option).length == DESKTOP_TEXT_LIMIT)
        val tooLong = exact.copy(title = exact.title + "字")
        check(tooLong.handoff(option).length > DESKTOP_TEXT_LIMIT)
        check(tooLong.handoff(null).length < DESKTOP_TEXT_LIMIT)
    }
}
