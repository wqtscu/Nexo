package org.nexo.field

import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID

internal const val MAX_USER_BYTES = 256 * 1024
internal const val DESKTOP_TEXT_LIMIT = 6000
internal const val SIZE_WARNING = "单条记录的五个文本字段合计不能超过 256 KiB。请缩短内容或拆成多条。"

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

    // The shared version only has second precision. Even rapid edits must expire earlier replies.
    fun nextUpdate(now: Long): Long = maxOf(now, (updatedAt / 1000 + 1) * 1000)

    fun matches(query: String): Boolean = query.isBlank() ||
        listOf(title, project, observation, reason, next, status, id).any { it.contains(query, ignoreCase = true) }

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
}
