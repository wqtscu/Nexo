package org.nexo.field

import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID

internal const val MAX_USER_BYTES = 256 * 1024
internal const val DESKTOP_TEXT_LIMIT = 6000
internal const val SIZE_WARNING = "单条记录的五个文本字段合计不能超过 256 KiB。请缩短内容或拆成多条。"

/** Writing prompts are hints only. They never enter a record or its export by default. */
internal enum class Capture(
    val title: String, val titleHint: String,
    val observation: String, val reason: String, val next: String,
) {
    Observation(
        "实验观察", "这次做了什么？",
        "改了哪一步？样品有什么变化？", "当时为什么这样做？有什么例外？", "下次怎样复现？提醒新人留意什么？",
    ),
    Incident(
        "异常排查", "哪里不对劲？",
        "异常从哪一步开始？与平时相差多少？", "怀疑哪个条件？哪些样品没出现异常？", "怎样只改一个条件来排查？",
    ),
    Meeting(
        "组会猜想", "会上提出了什么猜想？",
        "谁看到了什么现象？", "谁提出了不同解释？各有什么依据？", "什么结果能区分这两种解释？",
    ),
    Conference(
        "学术会议", "会议与场次",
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
    fun asPlainText(legacy: Boolean = false): String {
        val lineBreak = Regex("[\r\n\u000B\u000C\u0085\u2028\u2029]+")
        fun oneLine(value: String) = value.replace(lineBreak, " ").trim()
        return listOf(
            if (legacy) "Nexo · 现场记录" else "PalmProf · 现场记录",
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

    internal fun handoff(question: DesktopQuestion?, legacy: Boolean = false): String =
        asPlainText(legacy) + if (question == null) "" else "\n\n" + question.text
}

/** Records arrive newest first. Blank is its own key, distinct from a project named 未归档. */
internal fun List<FieldRecord>.projects(): Map<String, List<FieldRecord>> = groupBy { it.projectKey }

internal fun createDraft(text: String, project: String): FieldRecord {
    val first = text.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
    val titleEnd = first.offsetByCodePoints(0, minOf(48, first.codePointCount(0, first.length)))
    return FieldRecord(title = first.substring(0, titleEnd), observation = text, project = project)
}

internal fun FieldRecord.canSaveOver(original: FieldRecord?) = title.isNotBlank() && this != original

internal data class Answer(val field: MissingField, val text: String = "") {
    fun projectConflict(record: FieldRecord) = field == MissingField.Project && record.projectKey.isNotEmpty()

    // Never redirect a partially typed project name into an evidence field after editing.
    fun forRecord(record: FieldRecord): Answer =
        if (projectConflict(record) && text.isBlank()) Answer(record.followUpField) else this
}

internal val FieldRecord.followUpField: MissingField get() = missingField ?: MissingField.Next

// Never replace evidence or silently move an existing record to another project.
internal fun FieldRecord.appendAnswer(field: MissingField, answer: String): FieldRecord? {
    val text = answer.replace("\r\n", "\n").trim()
    if (text.isEmpty() || '\u0000' in text) return null
    fun append(original: String) = if (original.isEmpty()) text else "$original\n$text"
    return when (field) {
        MissingField.Observation -> copy(observation = append(observation))
        MissingField.Reason -> copy(reason = append(reason))
        MissingField.Next -> copy(next = append(next))
        MissingField.Project -> if (projectKey.isEmpty() && text.none { it in "\r\n\u000B\u000C\u0085\u2028\u2029" }) {
            copy(project = text)
        } else null
    }
}

internal fun List<FieldRecord>.recentPending(): List<FieldRecord> =
    asSequence().filterNot { it.reviewed }.take(3).toList()

internal fun List<FieldRecord>.projectClues(current: FieldRecord): List<FieldRecord> {
    val key = current.projectKey
    if (key.isEmpty()) return emptyList()
    return asSequence().filter { it.id != current.id && it.projectKey == key }.take(3).toList()
}
