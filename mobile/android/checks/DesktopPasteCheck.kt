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

    val draft = parse(reply.replace("\n", "\r\n")) as DesktopPaste.Suggestion
    check(draft.problem == null && draft.original == record)
    check(draft.proposed == record.copy(next = record.next + "\n" + body))
    check(draft.copy(text = "  edited  ").proposed == record.copy(next = record.next + "\nedited"))
    check(draft.copy(text = record.next).problem != null)
    check(draft.copy(text = "").problem != null)
    check(parse(body) == DesktopPaste.PlainText)
    check(parse("普通建议\n编号：A") == DesktopPaste.PlainText)
    val note = "登记交接\r\n仪器编号：A1\r\n记录时间：检测前后各一次"
    check(parse(note) == DesktopPaste.PlainText)
    check((parse(heading + note) as DesktopPaste.Suggestion).text == note.replace("\r\n", "\n"))
    check(parse(heading + "复核\n  " + reply.substringAfter('\n')) is DesktopPaste.Rejected)
    val malformed = parse(heading) as DesktopPaste.Rejected
    check(parse(reply.replace(record.updatedUtc, "2023-02-31T12:00:00Z")) == malformed)
    check(parse(reply.replace(record.updatedUtc, "2024-01-01T24:00:00Z")) == malformed)
    check(parse(" \n ") is DesktopPaste.Rejected)
    val emptyNext = parse(reply, record.copy(next = "")) as DesktopPaste.Suggestion
    check(emptyNext.proposed.next == body)

    val fastEdit = record.copy(updatedAt = record.nextUpdate(1_800L))
    check(!record.hasEdits(record))
    val padded = record.copy(title = "  夹具复核\n", project = " A ")
    check(!padded.hasEdits(record) && !record.hasEdits(padded))
    check(padded.forEditorSave() == record)
    check(padded.copy(next = record.next + " ").hasEdits(record))
    check(record.copy(project = "a").hasEdits(record))
    check(record.hasEdits(null))
    check((parse(reply, padded) as DesktopPaste.Suggestion).proposed == padded.copy(next = record.next + "\n" + body))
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
    check(over.problem?.contains("至少减少 1 字节") == true && over.proposed.next == boundary + "x")
    check(atLimit.proposed.copy(next = boundary + "🧪").sizeProblem()?.contains("至少减少 4 字节") == true)
    check(over.copy(text = "缩短").problem == null)

    val exported = record.asPlainText()
    check(exported.lines().size == 9 && "观察：换夹具 后异常" in exported)
    check("更新时间：1970-01-01T00:00:01Z" in exported)
    val padding = "a".repeat(DESKTOP_TEXT_LIMIT - exported.length - 2)
    check(record.copy(title = record.title + padding + "🧪").asPlainText().length == 6000)
    check(record.copy(title = record.title + padding + "🧪x").asPlainText().length == 6001)

    val records = listOf(
        record, minimal.copy(id = "blank", project = " \n"), record.copy(id = "same", project = " A ", reviewed = false),
        record.copy(id = "case", project = "a"), record.copy(id = "named", project = "未归档"),
    )
    val grouped = records.projects()
    check(grouped.keys.toList() == listOf("A", "", "a", "未归档"))
    check(grouped.getValue("A").filterNot { it.reviewed }.single().id == "same")
    check(grouped.getValue("").single().id == "blank")
    check(grouped.getValue("未归档").single().id == "named")
    check(records.projects("  a ").keys.toList() == listOf("A", "a"))
    check(records.projects("归档").keys.toList() == listOf("", "未归档"))
    check(records.projects("夹具").isEmpty())
    check(records.projects("A").getValue("A") == grouped.getValue("A"))

    val firstLine = "组".repeat(47) + "🧪"
    val transcript = " \r\n  " + firstLine + "讨论\r\n下一步：核查\n状态：已复核"
    val imported = createDraft(transcript, "A")
    check(imported.title == firstLine && imported.observation == transcript)
    check(!imported.reviewed && imported.next.isEmpty() && imported.project == "A")
    check(imported.createdAt == 0L && imported.updatedAt == 0L)
    check(createDraft("", "A").project == "A" && createDraft("", "").title.isEmpty())
    val joined = "A".repeat(47) + "👩‍💻"
    check(createDraft(joined + "B", "").title == joined)
    for (separator in "\r\n\u000B\u000C\u0085\u2028\u2029") {
        val raw = "$separator  第一行$separator 第二行"
        val noteDraft = createDraft(raw, "")
        check(noteDraft.title == "第一行" && noteDraft.observation == raw)
    }
    check(Capture.entries.map { it.title } == listOf("实验观察", "异常排查", "组会猜想", "学术会议"))
    check(minimal.missingField == MissingField.Observation)
    check(imported.missingField == MissingField.Reason)
    check(imported.copy(reason = "初步判断", next = "  ").missingField == MissingField.Next)
    check(record.copy(project = "  ").missingField == MissingField.Project)
    check(record.missingField == null)
    check(imported.defaultQuestion == DesktopQuestion.Conditions)
    check(record.copy(next = "").defaultQuestion == DesktopQuestion.Counterexample)
    check(record.defaultQuestion == DesktopQuestion.Verification)

    val longReason = "a".repeat(150) + "🧪" + "b".repeat(11) + "A17 夹具更换"
    val detailed = record.copy(reason = longReason)
    val preview = detailed.excerpt("a17", pending = false)
    check("A17" in preview && preview.startsWith("…🧪"))
    check(detailed.excerpt("", pending = true) == detailed.next && detailed.reason == longReason)
    val timeline = record.copy(reason = "复测🧪\n".repeat(100) + "Check fixture")
    check(timeline.matches(" FIXTURE ") && timeline.excerpt(" FIXTURE ", pending = true).endsWith("Check fixture"))
    check(timeline.copy(observation = "  夹具复核  ", reason = " ").excerpt("", false) == timeline.next)
    check(timeline.copy(observation = "a".repeat(159) + "👩‍💻b").excerpt("", false).endsWith("👩‍💻"))
    check(timeline.copy(reason = "Café").matches("cafe"))
    check(timeline.copy(reason = "Cafe\u0301").excerpt("CAFÉ", false) == "Cafe\u0301")
    check(listOf(timeline.copy(project = "Résumé")).projects("resume").isNotEmpty())

    check(record.handoff(null) == exported)
    val history = DesktopQuestion.ProjectHistory
    check(history.label == "回查项目")
    check(history.text == "只查桌面当前项目已授权的实验记录。找出与这次判断相关的旧观察和反例，注明记录名称与版本，给出下一步对照。")
    check(record.handoff(history) == exported + "\n\n" + history.text)
    check(listOf(record, minimal, imported, record.copy(next = "")).none { it.defaultQuestion == history })
    for (option in DesktopQuestion.entries) {
        val text = imported.handoff(option)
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
