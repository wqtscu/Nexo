package org.nexo.field

import java.text.Normalizer
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID

internal const val MAX_USER_BYTES = 256 * 1024
internal const val DESKTOP_TEXT_LIMIT = 6000

/** Writing prompts are hints only. They never enter a record or its export by default. */
internal enum class Capture(
    val title: String, val subtitle: String, val titleHint: String,
    val observation: String, val reason: String, val next: String,
) {
    Observation(
        "实验观察", "记下操作与变化", "这次做了什么？",
        "改了哪一步？样品有什么变化？", "当时为什么这样做？有什么例外？", "下次怎样复现？提醒新人留意什么？",
    ),
    Incident(
        "异常排查", "对比异常和正常样品", "哪里不对劲？",
        "异常从哪一步开始？与平时相差多少？", "怀疑哪个条件？哪些样品没出现异常？", "怎样只改一个条件来排查？",
    ),
    Meeting(
        "组会猜想", "留下分歧与验证办法", "会上提出了什么猜想？",
        "谁看到了什么现象？", "谁提出了不同解释？各有什么依据？", "什么结果能区分这两种解释？",
    ),
    Conference(
        "学术会议", "把报告线索带回项目", "会议与场次",
        "报告人提出了什么观点？展示了什么证据？", "这和手头的项目有什么关联？条件有何不同？", "下一步查什么，或联系哪位报告人？",
    ),
}

internal enum class MissingField(val label: String, val prompt: String) {
    Observation("观察", "当时做了什么，实际看到了什么？"),
    Reason("判断依据", "哪些现象让你这样判断？还有其他解释吗？"),
    Next("下一步", "做哪个对照能验证或推翻这个判断？"),
    Project("项目或批次", "属于哪个项目或批次？方便下次接着查。"),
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

    fun matches(query: String): Boolean {
        val term = query.trim()
        return term.isEmpty() || listOf(title, project, observation, reason, next, status, id)
            .any { it.searchIndex(term) >= 0 }
    }

    fun excerpt(query: String, pending: Boolean): String {
        val fields = if (pending) listOf(next, observation, reason) else listOf(observation, reason, next)
        val term = query.trim()
        if (term.isNotEmpty()) for (text in fields) {
            val hit = text.searchIndex(term)
            if (hit < 0) continue
            val start = text.contextStart(hit)
            val passage = text.characters(160, start).replace(lineBreak, " ")
            return (if (start > 0) "…" else "") + passage
        }
        val preview = fields.asSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() && it != title }
        return preview?.characters(160).orEmpty()
    }

    fun fitsByteLimit(): Boolean = sizeProblem() == null

    internal fun sizeProblem(): String? {
        val excess = listOf(title, project, observation, reason, next).sumOf { it.utf8Size() } - MAX_USER_BYTES
        return if (excess <= 0) null else "这条记录的文字合计超过 256 KiB（UTF-8）。内容已保留，请至少减少 $excess 字节后再试。"
    }

    /** Sharing changes the representation, never the stored multiline fields. */
    fun asPlainText(): String {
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
        it.ifEmpty { "未归档" }.searchIndex(term) >= 0
    }
}

// Count the original fields without allocating a second copy of a large paste.
private fun String.utf8Size(): Long {
    var bytes = 0L
    var i = 0
    while (i < length) {
        val code = codePointAt(i)
        bytes += when {
            code < 0x80 || code in 0xD800..0xDFFF -> 1
            code < 0x800 -> 2
            code < 0x10000 -> 3
            else -> 4
        }
        i += Character.charCount(code)
    }
    return bytes
}

private val lineBreak = Regex("[\r\n\u000B\u000C\u0085\u2028\u2029]+")
// Older Android regex engines can split a joined emoji at the zero-width joiner.
private val character = Regex("""\X(?:\u200D\X)*""")
private fun String.characters(limit: Int, start: Int = 0) =
    character.findAll(this, start).take(limit).joinToString("") { it.value }

private fun String.contextStart(hit: Int): Int {
    if (hit <= 12) return 0
    val starts = IntArray(12)
    val matcher = character.toPattern().matcher(this)
    var n = 0
    while (matcher.find() && matcher.start() < hit) starts[n++ % starts.size] = matcher.start()
    return starts[n % starts.size]
}

private val marks = Regex("""\p{Mn}+""")
private fun String.folded() = Normalizer.normalize(this, Normalizer.Form.NFD).replace(marks, "")

// Map an accent-insensitive search hit back to the original characters for excerpts.
private fun String.searchIndex(term: String): Int {
    val direct = indexOf(term, ignoreCase = true)
    if (direct >= 0 || isEmpty()) return direct
    val needle = term.folded()
    if (needle.isEmpty()) return -1
    val hit = folded().indexOf(needle, ignoreCase = true)
    if (hit <= 0) return hit
    var offset = 0
    for (part in character.findAll(this)) {
        offset += part.value.folded().length
        if (offset > hit) return part.range.first
    }
    return -1
}

internal fun createDraft(text: String, project: String): FieldRecord {
    val first = text.trimStart { it.isWhitespace() || it == '\u0085' }
        .takeWhile { it !in "\r\n\u000B\u000C\u0085\u2028\u2029" }.trimEnd()
    val title = first.characters(48)
    return FieldRecord(title = title, observation = text, project = project)
}
