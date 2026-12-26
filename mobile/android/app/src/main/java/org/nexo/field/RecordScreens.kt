package org.nexo.field

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
private fun ScreenHeader(
    book: Notebook,
    title: String,
    action: @Composable RowScope.() -> Unit = {},
) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 6.dp).heightIn(min = 60.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = book::back, enabled = !book.busy) {
            Icon(painterResource(R.drawable.ic_back), "返回")
        }
        Text(title, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        action()
    }
}

@Composable
private fun Field(
    label: String,
    value: String,
    enabled: Boolean,
    lines: Int = 1,
    maxLines: Int = Int.MAX_VALUE,
    hint: String? = null,
    change: (String) -> Unit,
) {
    OutlinedTextField(
        value = value,
        onValueChange = change,
        enabled = enabled,
        label = { Text(label) },
        placeholder = { if (hint != null) Text(hint) },
        singleLine = lines == 1,
        minLines = lines,
        maxLines = maxLines,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = MaterialTheme.colorScheme.secondary,
            focusedLabelColor = MaterialTheme.colorScheme.secondary,
            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
        ),
    )
}

@Composable
internal fun Editor(book: Notebook, draft: FieldRecord, modifier: Modifier) {
    val enabled = !book.busy
    val fits = remember(draft) { draft.fitsByteLimit() }
    val canSave = enabled && fits && draft.title.isNotBlank()
    val title = when {
        draft.createdAt != 0L -> "编辑记录"
        book.following -> "添加待跟进"
        else -> "新建记录"
    }
    Column(modifier) {
        ScreenHeader(book, title) {
            TextButton(
                enabled = canSave,
                onClick = { book.save(draft) },
            ) {
                Text(
                    if (enabled) "保存" else "保存中",
                    color = if (canSave) MaterialTheme.colorScheme.secondary
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
        if (!fits) {
            Text(
                SIZE_WARNING,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Field("标题（必填）", draft.title, enabled) { book.draft = draft.copy(title = it) }
            Field("项目或批次", draft.project, enabled) { book.draft = draft.copy(project = it) }
            Field("观察", draft.observation, enabled, lines = 4, hint = "现场发生了什么？") {
                book.draft = draft.copy(observation = it)
            }
            Field("判断依据", draft.reason, enabled, lines = 3, hint = "为什么这样调整？") {
                book.draft = draft.copy(reason = it)
            }
            Field("下一步", draft.next, enabled, lines = 2, hint = "还需要核实什么？") {
                book.draft = draft.copy(next = it)
            }
            Text(
                if (draft.createdAt == 0L) "保存到本机，加入待跟进。" else "当前状态 · ${draft.status}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun Fact(label: String, value: String) {
    if (value.isBlank()) return
    Spacer(Modifier.height(26.dp))
    Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Spacer(Modifier.height(7.dp))
    Text(value, style = MaterialTheme.typography.bodyLarge, lineHeight = 26.sp)
}

@Composable
internal fun SuggestionEditor(book: Notebook, draft: DesktopPaste.Suggestion, modifier: Modifier) {
    val record = draft.original
    val colors = MaterialTheme.colorScheme
    Column(modifier) {
        ScreenHeader(book, "确认桌面建议") {
            TextButton(onClick = book::confirmSuggestion, enabled = !book.busy && draft.problem == null) {
                Text(if (book.busy) "保存中" else "确认追加", fontWeight = FontWeight.Bold)
            }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(20.dp)) {
            Text(record.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(8.dp))
            Text(
                "更新于 ${formatTime(record.updatedAt)} · ${record.status}",
                style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
            )
            Fact("项目或批次", record.project)
            Fact("原下一步", record.next)
            Spacer(Modifier.height(20.dp))
            Field("追加到「下一步」", draft.text, !book.busy, lines = 4, maxLines = 10) {
                book.suggestion = draft.copy(text = it)
            }
            Spacer(Modifier.height(8.dp))
            Text(
                draft.problem ?: "请核对建议来源和内容。确认后保留原文和复核状态。",
                style = MaterialTheme.typography.bodySmall,
                color = if (draft.problem == null) colors.onSurfaceVariant else colors.error,
            )
        }
    }
}

@Composable
internal fun Detail(book: Notebook, record: FieldRecord, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    Column(modifier) {
        ScreenHeader(book, "现场记录") {
            TextButton(enabled = !book.busy, onClick = { book.draft = record }) { Text("编辑") }
            IconButton(enabled = !book.busy, onClick = {
                if (record.fitsByteLimit()) book.preview = true else book.message = SIZE_WARNING
            }) {
                Icon(painterResource(R.drawable.ic_share), "预览并分享这一条")
            }
        }
        SelectionContainer(Modifier.weight(1f).fillMaxWidth()) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(22.dp)) {
                Text(record.status, style = MaterialTheme.typography.labelLarge, color = colors.secondary)
                Spacer(Modifier.height(10.dp))
                Text(record.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                Text(
                    "更新于 ${formatTime(record.updatedAt)}", style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant,
                )
                Fact("项目或批次", record.project)
                Fact("观察", record.observation)
                Fact("判断依据", record.reason)
                Fact("下一步", record.next)
            }
        }
        Button(
            enabled = !book.busy,
            onClick = { book.save(record.copy(reviewed = !record.reviewed)) },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp).heightIn(min = 54.dp),
        ) {
            if (!record.reviewed) {
                Icon(painterResource(R.drawable.ic_check), null)
                Spacer(Modifier.width(8.dp))
            }
            Text(if (record.reviewed) "重新跟进" else "标记已复核", fontSize = 16.sp)
        }
    }
}

@Composable
internal fun SharePreview(book: Notebook, record: FieldRecord, modifier: Modifier) {
    val context = LocalContext.current
    val plain = remember(record) { record.asPlainText() }
    val tooLong = plain.length > DESKTOP_TEXT_LIMIT
    Column(modifier) {
        ScreenHeader(book, "分享预览") {
            TextButton(onClick = { copyRecord(context, book, plain) }) { Text("复制到剪贴板") }
        }
        HorizontalDivider()
        SelectionContainer(Modifier.weight(1f).fillMaxWidth()) {
            Text(
                plain, lineHeight = 27.sp,
                modifier = Modifier.verticalScroll(rememberScrollState()).padding(22.dp),
            )
        }
        Text(
            if (tooLong) "超过桌面交接上限（$DESKTOP_TEXT_LIMIT 个 UTF-16 单元）。复制和分享会保留全文，请精简后再交接。"
            else "仅分享上方这一条记录。复制后可粘贴到桌面对话。",
            modifier = Modifier.padding(horizontal = 22.dp),
            color = if (tooLong) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodySmall,
        )
        Button(
            onClick = { shareText(context, book, record) },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp).heightIn(min = 54.dp),
        ) {
            Icon(painterResource(R.drawable.ic_share), null)
            Spacer(Modifier.width(8.dp))
            Text("分享纯文本", fontSize = 16.sp)
        }
    }
}
