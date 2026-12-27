package org.nexo.field

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun ScreenHeader(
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
    focus: Boolean = false,
    change: (String) -> Unit,
) {
    val requester = remember { FocusRequester() }
    OutlinedTextField(
        value = value,
        onValueChange = change,
        enabled = enabled,
        label = { Text(label) },
        placeholder = { if (hint != null) Text(hint) },
        singleLine = lines == 1,
        minLines = lines,
        maxLines = maxLines,
        modifier = Modifier.fillMaxWidth().focusRequester(requester),
        shape = RoundedCornerShape(14.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = MaterialTheme.colorScheme.secondary,
            focusedLabelColor = MaterialTheme.colorScheme.secondary,
            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
        ),
    )
    if (focus) LaunchedEffect(requester) { requester.requestFocus() }
}

@Composable
internal fun TextImport(book: Notebook, text: String, modifier: Modifier) {
    Column(modifier) {
        ScreenHeader(book, "导入文字") {
            TextButton(onClick = { book.paste(text) }, enabled = text.isNotBlank() && !book.busy) {
                Text("核对草稿")
            }
        }
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Headline("把讨论带回项目")
            Caption("只粘贴获准使用的会议纪要或设备转写。请先去掉无关姓名和私密内容。")
            Field("原文", text, true, lines = 6, maxLines = 14, hint = "长按粘贴或直接输入…") {
                book.importText = it
            }
            Caption("普通文字的首行会用作标题，全文放入「观察」。桌面建议会先匹配原记录，确认后才写入。本机不会自动录音或读取设备。")
        }
    }
}

@Composable
internal fun Editor(book: Notebook, draft: FieldRecord, modifier: Modifier) {
    val enabled = !book.busy
    val fits = remember(draft) { draft.fitsByteLimit() }
    val canSave = enabled && fits && draft.title.isNotBlank()
    val capture = book.capture
    val focus = book.focusField
    val title = when {
        draft.createdAt != 0L -> "编辑记录"
        capture != null -> capture.title
        book.tab == Tab.Follow -> "添加待跟进"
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
            if (draft.createdAt == 0L) Caption(capture?.subtitle ?: "先写一句标题就能保存，其他细节可以回头再补。")
            Field("标题（必填）", draft.title, enabled, hint = capture?.titleHint ?: "最值得记住的是什么？") {
                book.draft = draft.copy(title = it)
            }
            Field("项目或批次", draft.project, enabled, hint = "同名记录会自动归到一起", focus = focus == MissingField.Project) {
                book.draft = draft.copy(project = it)
            }
            Field("观察", draft.observation, enabled, lines = 4, maxLines = 12,
                hint = capture?.observation ?: MissingField.Observation.prompt, focus = focus == MissingField.Observation) {
                book.draft = draft.copy(observation = it)
            }
            Field("判断依据", draft.reason, enabled, lines = 3, maxLines = 12,
                hint = capture?.reason ?: MissingField.Reason.prompt, focus = focus == MissingField.Reason) {
                book.draft = draft.copy(reason = it)
            }
            Field("下一步", draft.next, enabled, lines = 3, maxLines = 12,
                hint = capture?.next ?: MissingField.Next.prompt, focus = focus == MissingField.Next) {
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
            TextButton(enabled = !book.busy, onClick = { book.edit(record) }) { Text("编辑") }
            IconButton(enabled = !book.busy, onClick = { book.openPreview(record) }) {
                Icon(painterResource(R.drawable.ic_share), "预览并分享这一条")
            }
        }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(22.dp)) {
            SelectionContainer {
                Column {
                    Text(record.status, style = MaterialTheme.typography.labelLarge, color = colors.primary)
                    Spacer(Modifier.height(10.dp))
                    Headline(record.title)
                    Spacer(Modifier.height(8.dp))
                    Caption("更新于 ${formatTime(record.updatedAt)}")
                    Fact("项目或批次", record.project)
                    Fact("观察", record.observation)
                    Fact("判断依据", record.reason)
                    Fact("下一步", record.next)
                }
            }
            record.missingField?.let { missing ->
                Spacer(Modifier.height(22.dp))
                Column(
                    Modifier.fillMaxWidth().background(colors.secondaryContainer, RoundedCornerShape(18.dp))
                        .padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp),
                ) {
                    Text("本机提示  ·  ${missing.label}未填写", style = MaterialTheme.typography.labelLarge, color = colors.primary)
                    Spacer(Modifier.height(8.dp))
                    Text(missing.prompt)
                    TextButton(onClick = { book.edit(record, missing) }, enabled = !book.busy) {
                        Text("补充${missing.label}")
                    }
                }
            }
            Spacer(Modifier.height(26.dp))
            OutlinedButton(
                enabled = !book.busy, onClick = { book.save(record.copy(reviewed = !record.reviewed)) },
                modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp), shape = RoundedCornerShape(16.dp),
            ) {
                Icon(painterResource(if (record.reviewed) R.drawable.ic_note else R.drawable.ic_check), null)
                Spacer(Modifier.width(8.dp))
                Text(if (record.reviewed) "重新跟进" else "标记已复核", fontSize = 16.sp)
            }
        }
        Box(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
            PrimaryAction("请桌面核查", R.drawable.ic_desktop, !book.busy) {
                book.openPreview(record, record.defaultQuestion)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SharePreview(book: Notebook, record: FieldRecord, modifier: Modifier) {
    val context = LocalContext.current
    val question = book.question
    val plain = remember(record, question) { record.handoff(question) }
    val tooLong = plain.length > DESKTOP_TEXT_LIMIT
    val allowed = question == null || !tooLong
    Column(modifier) {
        ScreenHeader(book, if (question == null) "分享预览" else "请桌面核查") {
            TextButton(enabled = allowed, onClick = { copyRecord(context, book, plain) }) { Text("复制全文") }
        }
        Column(
            Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text("带上一个问题", style = MaterialTheme.typography.titleMedium)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                DesktopQuestion.entries.forEach { option ->
                    FilterChip(
                        selected = question == option, onClick = { book.question = option },
                        label = { Text(option.label) },
                    )
                }
                FilterChip(selected = question == null, onClick = { book.question = null }, label = { Text("仅记录") })
            }
            if (question == null) {
                Caption("仅分享下方这一条记录。需要核查时，请在桌面对话里另起一行提问。")
            } else {
                Text(question.text, color = MaterialTheme.colorScheme.primary)
                Caption(
                    if (question == DesktopQuestion.ProjectHistory) "请先在桌面选好项目，再粘贴发送。手机的项目名不会切换桌面项目。"
                    else "问题会另起一行附在记录外。复制全文到桌面对话，附上原始数据。收到回复后，选「复制到手机」，回到「跟进」粘贴。"
                )
            }
            if (tooLong) {
                val tip = if (allowed) "仍可分享全文，请精简后再交接。" else "请精简后再核查，或选择「仅记录」分享全文。"
                Text("超过桌面上限（$DESKTOP_TEXT_LIMIT 个 UTF-16 单元）。$tip", color = MaterialTheme.colorScheme.error)
            }
            Caption("分享前请检查接收方和以下全文。")
            SelectionContainer {
                Text(
                    plain, lineHeight = 26.sp,
                    modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(18.dp))
                        .padding(16.dp),
                )
            }
        }
        Box(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
            PrimaryAction("分享纯文本", R.drawable.ic_share, allowed) { shareText(context, book, plain) }
        }
    }
}
