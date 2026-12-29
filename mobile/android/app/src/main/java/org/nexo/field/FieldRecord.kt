package org.nexo.field

import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID

internal const val MAX_USER_BYTES = 256 * 1024
internal const val DESKTOP_TEXT_LIMIT = 6000
internal const val SIZE_WARNING = "单条记录的五个文本字段合计不能超过 256 KiB。请缩短内容或拆成多条。"

/** Writing prompts are hints only. They never enter a record or its export by default. */
internal enum class Capture(
    val title: String, val subtitle: String, val titleHint: String,
    val observation: String, val reason: String, val next: String,
) {
    Observation(
        "实验观察", "记下操作与变化", "这次做了什么？",
        "哪一步做了调整？看到了什么变化？", "为什么这样做？什么情况下会保留原来的做法？", "下次怎样复现？提醒新人留意什么？",
    ),
    Incident(
        "异常排查", "对比异常和正常样品", "哪里不对劲？",
        "异常从哪一步开始？哪些样品表现正常？", "当时换了什么？还有哪些可能的解释？", "补哪个对照可以排除一种解释？",
    ),
    Meeting(
        "组会猜想", "留下分歧与验证办法", "会上提出了什么猜想？",
        "哪条结果引起了讨论？", "谁提出了什么猜想？大家的分歧在哪里？", "如果猜想成立，会看到什么？什么结果会推翻它？",
    ),
    Conference(
        "学术会议", "把报告线索带回项目", "会议与场次",
        "报告人提出了什么观点？展示了什么证据？", "这和手头的项目有什么关联？条件有何不同？", "会后联系谁、查哪篇论文，或补做什么验证？",
    ),
}

internal enum class MissingField(val label: String, val prompt: String) {
    Observation("观察", "现场做了什么，实际看到了什么？"),
    Reason("判断依据", "哪些细节让你作出这个判断？"),
    Next("下一步", "哪一个对照最能检验你的判断？"),
    Project("项目或批次", "这次记录属于哪个项目或样品批次？"),
}

// Only explicit, fixed questions may appear outside the nine-line evidence frame.
internal enum class DesktopQuestion(val label: String, val text: String) {
    Conditions("核对条件", "请核对记录与所附数据的批次、工位和测试条件。哪些结果可以直接比较？还有哪些差异会影响判断？"),
    Counterexample("寻找反例", "请在所附证据中找出不符合这条判断的样品。哪些反例会改变结论？还缺什么证据？"),
    Verification("设计验证", "请列出两种可能的解释，设计一个能区分它们的对照，并说明什么结果会推翻原来的猜想。"),
    ProjectHistory("回查项目", "只查桌面当前项目已授权的实验记录。找出与这次判断相关的旧观察和反例，注明记录名称与版本，给出下一步对照。"),
}

data class FieldRecord(
    val id: String = UUID.randomUUID().toString(),
    val title: String = "",
    val project: String = "",
    val observation: String = "",
    val reason: String = "",
    val next: String = "",
    val reviewed: Boolean = false,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
) {
    val status: String get() = if (reviewed) "已复核" else "待跟进"
    val updatedUtc: String get() = Instant.ofEpochMilli(updatedAt).truncatedTo(ChronoUnit.SECONDS).toString()
    val projectKey: String get() = project.trim()

    internal fun forEditorSave(): FieldRecord = copy(title = title.trim(), project = projectKey)

    // Changes to writing prompts and trimmed margins must not expire a desktop reply.
    internal fun hasEdits(original: FieldRecord?): Boolean =
        original == null || forEditorSave() != original.forEditorSave()

    internal val missingField: MissingField? get() = when {
        observation.isBlank() -> MissingField.Observation
        reason.isBlank() -> MissingField.Reason
        next.isBlank() -> MissingField.Next
        projectKey.isEmpty() -> MissingField.Project
        else -> null
    }

    internal val defaultQuestion: DesktopQuestion get() = when {
        observation.isBlank() || reason.isBlank() -> DesktopQuestion.Conditions
        next.isBlank() -> DesktopQuestion.Counterexample
        else -> DesktopQuestion.Verification
    }

    // The shared version only has second precision. Even rapid edits must expire earlier replies.
    fun nextUpdate(now: Long): Long = maxOf(now, (updatedAt / 1000 + 1) * 1000)

    fun matches(query: String): Boolean = query.isBlank() ||
        listOf(title, project, observation, reason, next, status, id).any { it.contains(query, ignoreCase = true) }

    fun excerpt(query: String, pending: Boolean): String {
        val fields = if (pending) listOf(next, observation, reason) else listOf(observation, reason, next)
        val match = if (query.isBlank()) null else fields.firstOrNull { it.contains(query, ignoreCase = true) }
        val text = match ?: fields.firstOrNull { it.isNotBlank() && it != title } ?: return ""
        val hit = if (match == null) 0 else text.indexOf(query, ignoreCase = true)
        var start = (hit - 12).coerceAtLeast(0)
        if (start > 0 && text[start].isLowSurrogate()) start--
        var end = (start + 160).coerceAtMost(text.length)
        if (end < text.length && text[end - 1].isHighSurrogate()) end--
        return (if (start > 0) "…" else "") + text.substring(start, end).replace('\n', ' ').trim() +
            (if (end < text.length) "…" else "")
    }

    // Count only user content. Reject before allocating a large array for an oversized paste.
    fun fitsByteLimit(): Boolean {
        var remaining = MAX_USER_BYTES
        for (field in listOf(title, project, observation, reason, next)) {
            if (field.length > remaining) return false
            remaining -= field.toByteArray(Charsets.UTF_8).size
            if (remaining < 0) return false
        }
        return true
    }

    /** Sharing changes the representation, never the stored multiline fields. */
    fun asPlainText(): String {
        val lineBreak = Regex("[\r\n\u000B\u000C\u0085\u2028\u2029]+")
        fun oneLine(value: String) = value.replace(lineBreak, " ").trim()
        return listOf(
            "Nexo · 现场记录",
            "编号：${id.lowercase()}",
            "更新时间：$updatedUtc",
            "标题：${oneLine(title)}",
            "项目或批次：${oneLine(project)}",
            "观察：${oneLine(observation)}",
            "判断依据：${oneLine(reason)}",
            "下一步：${oneLine(next)}",
            "状态：$status",
        ).joinToString("\n")
    }

    internal fun handoff(question: DesktopQuestion?): String =
        asPlainText() + if (question == null) "" else "\n\n" + question.text
}

/** Records arrive newest first. Blank is its own key, distinct from a project named 未归档. */
internal fun List<FieldRecord>.projects(query: String = ""): Map<String, List<FieldRecord>> {
    val groups = groupBy { it.projectKey }
    val term = query.trim()
    return if (term.isEmpty()) groups else groups.filterKeys {
        it.ifEmpty { "未归档" }.contains(term, ignoreCase = true)
    }
}

// Older Android regex engines can split a joined emoji at the zero-width joiner.
private val titleCharacter = Regex("""\X(?:\u200D\X)*""")

internal fun createDraft(text: String, project: String): FieldRecord {
    val first = text.trimStart { it.isWhitespace() || it == '\u0085' }
        .takeWhile { it !in "\r\n\u000B\u000C\u0085\u2028\u2029" }.trimEnd()
    val title = titleCharacter.findAll(first).take(48).joinToString("") { it.value }
    return FieldRecord(title = title, observation = text, project = project)
}
