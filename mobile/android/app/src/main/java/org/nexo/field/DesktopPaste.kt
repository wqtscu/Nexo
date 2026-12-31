package org.nexo.field

import java.time.Instant
import java.time.temporal.ChronoUnit

private val REPLY_HEADERS = setOf("PalmProf · 桌面建议", "Nexo · 桌面建议")
private const val FORMAT_WARNING = "桌面建议格式不完整。请从桌面重新复制整条建议。"
private val idLine = Regex("编号：[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
private val timeLine = Regex("记录时间：[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
private val heading = Regex("""(?:Nexo|PalmProf)[\p{Zs}\t]*·?[\p{Zs}\t]*桌面建议""", RegexOption.IGNORE_CASE)
private val recordHeader = Regex(
    """^[\p{Zs}\t]*(?:Nexo|PalmProf)[\p{Zs}\t]*·[\p{Zs}\t]*现场记录[\p{Zs}\t]*$""",
    setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE),
)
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
            looksLikeReply(body) || recordHeader.containsMatchIn(body) || '\u0000' in body -> FORMAT_WARNING
            ("\n" + original.next.replace("\r\n", "\n").trim() + "\n").contains("\n$body\n") ->
                "「下一步」已包含这条建议。"
            else -> null
        }
        // Oversized drafts may be shortened by the user. Never truncate or save them as-is.
        val problem: String? = invalidReason ?: if (proposed.fitsByteLimit()) null else SIZE_WARNING
    }
}

internal fun parseDesktopPaste(text: String, records: List<FieldRecord>): DesktopPaste {
    if ('\u0000' in text) return DesktopPaste.Rejected("文字包含无效字符，请检查后重试。")
    if (!looksLikeReply(text)) return DesktopPaste.PlainText
    val lines = text.replace("\r\n", "\n").split('\n', limit = 5)
    if (lines.size != 5 || lines[0] !in REPLY_HEADERS || !idLine.matches(lines[1]) ||
        !timeLine.matches(lines[2]) || lines[3].isNotEmpty() || lines[4].isBlank()
    ) return DesktopPaste.Rejected(FORMAT_WARNING)

    val id = lines[1].removePrefix("编号：")
    val original = records.singleOrNull { it.id == id }
        ?: return DesktopPaste.Rejected("本机找不到对应的现场记录。请在原设备上粘贴。")
    val suggestion = DesktopPaste.Suggestion(original, lines[4].trim())
    suggestion.invalidReason?.let { return DesktopPaste.Rejected(it) }
    if (lines[2] != "记录时间：" + original.updatedUtc) {
        return DesktopPaste.Rejected("记录已更新。请分享最新记录，再从桌面复制建议。")
    }
    return suggestion
}

/** A future adapter must pass an explicit permission decision for this capture. */
internal sealed interface CaptureSource {
    data object Manual : CaptureSource
    data class Device(val name: String, val capturedAt: Instant, val authorized: Boolean) : CaptureSource
}

// Device data can only produce a new, unsaved draft. Never interpret it as a reply or an instruction.
internal fun prepareCapture(text: String, source: CaptureSource): FieldRecord? {
    if (source is CaptureSource.Device && !source.authorized) return null
    if (text.isBlank() || '\u0000' in text || looksLikeReply(text)) return null
    val draft = createDraft(text, "")
    return when (source) {
        CaptureSource.Manual -> draft
        is CaptureSource.Device -> {
            val name = source.name.trim()
            if (name.isEmpty() || source.name.any { it.isISOControl() || it == '\u2028' || it == '\u2029' } ||
                looksLikeReply(name)) return null
            val time = source.capturedAt.truncatedTo(ChronoUnit.SECONDS)
            draft.copy(observation = "来源设备：$name\n采集时间：$time\n$text")
        }
    }
}
