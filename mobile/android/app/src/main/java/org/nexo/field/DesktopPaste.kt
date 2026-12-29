package org.nexo.field

import java.time.Instant
import java.time.format.DateTimeParseException

private const val REPLY_HEADER = "Nexo · 桌面建议"
private const val FORMAT_WARNING = "桌面建议格式不完整。请在桌面重新复制整条建议，保留编号和记录时间。"
private val idLine = Regex("编号：[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
private val timeLine = Regex("记录时间：[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
private val heading = Regex("""Nexo[\p{Zs}\t]*·?[\p{Zs}\t]*桌面建议""", RegexOption.IGNORE_CASE)
private val metadata = Regex("""^[\p{Zs}\t]*编号[\p{Zs}\t]*[：:][^\r\n]*\r?\n[\p{Zs}\t]*记录时间[\p{Zs}\t]*[：:]""", RegexOption.MULTILINE)

/** Recognize broken or quoted envelopes too. They must never become unrelated new records. */
private fun looksLikeReply(text: String): Boolean = heading.containsMatchIn(text) || metadata.containsMatchIn(text)

internal sealed interface DesktopPaste {
    data object PlainText : DesktopPaste
    data class Rejected(val message: String) : DesktopPaste

    data class Suggestion(val original: FieldRecord, val text: String) : DesktopPaste {
        private val body = text.replace("\r\n", "\n").trim()
        val proposed = original.copy(next = if (original.next.isEmpty()) body else original.next + "\n" + body)
        val invalidReason: String? = when {
            body.isEmpty() -> "请输入要追加的建议。"
            looksLikeReply(body) || '\u0000' in body -> FORMAT_WARNING
            ("\n" + original.next.replace("\r\n", "\n").trim() + "\n").contains("\n$body\n") ->
                "这条建议已在「下一步」中，无需重复添加。"
            else -> null
        }
        // Oversized drafts may be shortened by the user. Never truncate or save them as-is.
        val problem: String? = invalidReason ?: proposed.sizeProblem()
    }
}

internal fun parseDesktopPaste(text: String, records: List<FieldRecord>): DesktopPaste {
    if (text.isBlank()) return DesktopPaste.Rejected("剪贴板中没有可用文字。")
    if (!looksLikeReply(text)) return DesktopPaste.PlainText
    val lines = text.replace("\r\n", "\n").split('\n', limit = 5)
    if (lines.size != 5 || lines[0] != REPLY_HEADER || !idLine.matches(lines[1]) ||
        !timeLine.matches(lines[2]) || lines[3].isNotEmpty() || lines[4].isBlank()
    ) return DesktopPaste.Rejected(FORMAT_WARNING)

    val stamp = lines[2].removePrefix("记录时间：")
    val canonical = try { Instant.parse(stamp).toString() } catch (_: DateTimeParseException) { null }
    if (canonical != stamp || looksLikeReply(lines[4]) || '\u0000' in lines[4]) {
        return DesktopPaste.Rejected(FORMAT_WARNING)
    }
    val id = lines[1].removePrefix("编号：")
    val original = records.singleOrNull { it.id == id }
        ?: return DesktopPaste.Rejected("本机找不到这个编号。请在原来分享记录的设备上粘贴。")
    val suggestion = DesktopPaste.Suggestion(original, lines[4].trim())
    suggestion.invalidReason?.let { return DesktopPaste.Rejected(it) }
    if (stamp != original.updatedUtc) {
        return DesktopPaste.Rejected("这条记录已更新。请重新分享最新记录，再从桌面复制建议。")
    }
    return suggestion
}
