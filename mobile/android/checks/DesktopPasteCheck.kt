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
    check(exported.lines().size == 9 && "观察：换夹具 后异常" in exported)
    check("更新时间：1970-01-01T00:00:01Z" in exported)
    val padding = "a".repeat(DESKTOP_TEXT_LIMIT - exported.length - 2)
    check(record.copy(title = record.title + padding + "🧪").asPlainText().length == 6000)
    check(record.copy(title = record.title + padding + "🧪x").asPlainText().length == 6001)
}
