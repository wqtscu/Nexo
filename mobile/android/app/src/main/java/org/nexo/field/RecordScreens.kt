package org.nexo.field

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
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
        Text(title, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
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
    trailing: (@Composable () -> Unit)? = null,
    change: (String) -> Unit,
) {
    OutlinedTextField(
        value = value,
        onValueChange = change,
        enabled = enabled,
        label = { Text(label) },
        trailingIcon = trailing,
        placeholder = { if (hint != null) Text(hint) },
        singleLine = lines == 1,
        minLines = lines,
        maxLines = maxLines,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = MaterialTheme.colorScheme.secondary,
            focusedLabelColor = MaterialTheme.colorScheme.secondary,
            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
        ),
    )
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
private fun ChoiceMenu(
    label: String, choices: List<String>, enabled: Boolean, iconOnly: Boolean = false, choose: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        TextButton(enabled = enabled, onClick = { expanded = true }) {
            if (!iconOnly) Text(label)
            Icon(painterResource(R.drawable.ic_chevron), if (iconOnly) label else null,
                Modifier.size(18.dp).rotate(90f))
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            choices.forEach { choice ->
                DropdownMenuItem(text = { Text(choice) }, onClick = {
                    expanded = false
                    choose(choice)
                })
            }
        }
    }
}

@Composable
internal fun Editor(book: Notebook, draft: FieldRecord, modifier: Modifier) {
    val enabled = !book.busy
    val fits = remember(draft) { draft.fitsByteLimit() }
    val canSave = enabled && fits && draft.canSaveOver(book.selected)
    val capture = book.capture
    val projects = remember(book.records) { book.records.map { it.projectKey }.filter { it.isNotEmpty() }.distinct() }
    val title = if (draft.createdAt != 0L) "编辑记录" else "新建记录"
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
            ChoiceMenu(capture?.title ?: "自由记录", listOf("自由记录") + Capture.entries.map { it.title }, enabled) { title ->
                book.capture = Capture.entries.firstOrNull { it.title == title }
            }
            Field("标题（必填）", draft.title, enabled, hint = capture?.titleHint ?: "最值得记住的是什么？") {
                book.draft = draft.copy(title = it)
            }
            Caption("仅标题必填，内容只保存在本机。")
            Field("项目或批次", draft.project, enabled, hint = "同名记录会自动归到一起",
                trailing = if (projects.isEmpty()) null else {
                    { ChoiceMenu("选择已有项目", projects, enabled, iconOnly = true) { book.draft = draft.copy(project = it) } }
                }) {
                book.draft = draft.copy(project = it)
            }
            Field("观察", draft.observation, enabled, lines = 4, maxLines = 12,
                hint = capture?.observation ?: MissingField.Observation.prompt) {
                book.draft = draft.copy(observation = it)
            }
            Field("判断依据", draft.reason, enabled, lines = 3, maxLines = 12,
                hint = capture?.reason ?: MissingField.Reason.prompt) {
                book.draft = draft.copy(reason = it)
            }
            Field("下一步", draft.next, enabled, lines = 3, maxLines = 12,
                hint = capture?.next ?: MissingField.Next.prompt) {
                book.draft = draft.copy(next = it)
            }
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
private fun ColumnScope.Evidence(record: FieldRecord) {
    val titleInText = record.observation.trimStart().startsWith(record.title)
    Text(
        "${formatTime(record.updatedAt)}   ${record.status}", Modifier.align(Alignment.End),
        color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
    )
    SelectionContainer(Modifier.align(Alignment.End).padding(start = 24.dp)) {
        Column(
            Modifier.background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(22.dp))
                .padding(horizontal = 17.dp, vertical = 13.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!titleInText) Text(record.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            RecordSection(if (titleInText) null else "观察", record.observation)
            RecordSection("判断依据", record.reason)
            RecordSection("下一步", record.next)
        }
    }
}

@Composable
private fun RecordSection(label: String?, text: String) {
    if (text.isBlank()) return
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (label != null) Text(label, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
        Text(text, style = MaterialTheme.typography.bodyLarge, lineHeight = 25.sp)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Detail(book: Notebook, record: FieldRecord, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val answer = book.answer(record)
    val clues = remember(record, book.records) { book.records.projectClues(record) }
    var options by remember { mutableStateOf(false) }
    var online by remember(record.updatedAt) { mutableStateOf(false) }
    var question by remember(record.updatedAt) { mutableStateOf<String?>(null) }
    var typing by remember { mutableStateOf(false) }
    val scroll = rememberLazyListState()
    LaunchedEffect(typing, answer.field, record.updatedAt, question) {
        if (typing || question != null) scroll.animateScrollToItem(1)
    }
    Column(modifier) {
        ScreenHeader(book, record.projectKey.ifEmpty { "PalmProf" }) {
            TextButton(enabled = !book.busy, onClick = { book.edit(record) }) { Text("编辑", color = colors.onSurface) }
            IconButton(enabled = !book.busy, onClick = { book.openPreview(record) }) {
                Icon(painterResource(R.drawable.ic_share), "预览并分享这一条")
            }
        }
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth().padding(horizontal = 18.dp), state = scroll,
            contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) { Evidence(record) }
            }
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                            Image(painterResource(R.drawable.nexo_reader), null,
                                Modifier.size(28.dp).background(if (isSystemInDarkTheme()) Color.White else Color.Transparent, CircleShape))
                            Text("PalmProf", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                            Text(if (question == null) "本机提示" else "DeepSeek 追问", style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
                        }
                        TextButton(enabled = !book.busy, onClick = { online = true }) {
                            Icon(painterResource(R.drawable.ic_sparkle), null, Modifier.size(18.dp))
                            Spacer(Modifier.width(4.dp))
                            Text("深入追问")
                        }
                    }
                    Text(
                        question ?: if (record.next.isNotBlank() && answer.field == MissingField.Next)
                            "有了新结果，下一步还想验证什么？"
                        else answer.field.prompt,
                        style = MaterialTheme.typography.bodyLarge, lineHeight = 25.sp,
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(enabled = !book.busy, onClick = { book.openPreview(record, record.defaultQuestion) }) {
                            Icon(painterResource(R.drawable.ic_desktop), null, Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("请桌面核查")
                        }
                        TextButton(
                            enabled = !book.busy, colors = ButtonDefaults.textButtonColors(contentColor = colors.onSurfaceVariant),
                            onClick = { book.save(record.copy(reviewed = !record.reviewed)) },
                        ) {
                            Icon(painterResource(if (record.reviewed) R.drawable.ic_note else R.drawable.ic_check),
                                null, Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(if (record.reviewed) "移回待跟进" else "标记已复核")
                        }
                    }
                }
            }
            if (clues.isNotEmpty()) item {
                HorizontalDivider(Modifier.padding(vertical = 10.dp))
                Caption("同项目记录")
                clues.forEach { other ->
                    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, enabled = !book.busy) {
                        book.openRecord(other, related = true)
                    }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(other.title, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(formatTime(other.updatedAt).substringBefore(" "), Modifier.padding(horizontal = 8.dp),
                            color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                        Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(16.dp), tint = colors.outline)
                    }
                }
            }
        }
        if (answer.projectConflict(record)) {
            Text("已有项目，请点「＋」重新选择补充内容。", Modifier.padding(horizontal = 18.dp),
                style = MaterialTheme.typography.bodySmall, color = colors.error)
        }
        Composer(answer.text, "补充${answer.field.label}", "选择补充内容", "追加到${answer.field.label}", !book.busy,
            onChange = { book.updateAnswer(record, answer.copy(text = it)) },
            onOptions = { options = true }, onSend = book::send, onFocus = { typing = it })
    }
    if (online) DeepSeekDialog(record, onQuestion = {
        question = it
        online = false
    }) { online = false }
    if (options) AnswerSheet(book, record, answer) { options = false }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AnswerSheet(book: Notebook, record: FieldRecord, answer: Answer, close: () -> Unit) {
    ModalBottomSheet(
        onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 20.dp)) {
            Caption("选择要补充的内容，原文会保留")
            MissingField.entries.filter { it != MissingField.Project || record.projectKey.isEmpty() }.forEach { field ->
                Row(
                    Modifier.fillMaxWidth().clickable(role = Role.Button) {
                        book.updateAnswer(record, answer.copy(field = field))
                        close()
                    }.heightIn(min = 54.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(field.label, Modifier.weight(1f))
                    if (answer.field == field) Icon(painterResource(R.drawable.ic_check), "当前选择")
                }
            }
            HorizontalDivider()
            TextButton(onClick = { close(); book.edit(record) }) { Text("编辑记录") }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SharePreview(book: Notebook, record: FieldRecord, modifier: Modifier) {
    val context = LocalContext.current
    val question = book.question
    var legacy by remember(record.id) { mutableStateOf(false) }
    val plain = remember(record, question, legacy) { record.handoff(question, legacy) }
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
                    else "问题会另起一行附在记录外。复制全文到桌面对话，附上原始数据。收到回复后，选「复制到手机」，回到首页，点「＋」粘贴桌面回复。"
                )
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("兼容旧版桌面", Modifier.weight(1f))
                Switch(checked = legacy, onCheckedChange = { legacy = it })
            }
            Caption("如果桌面只识别 Nexo，请开启兼容模式后再粘贴。仅更换第一行标识。")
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
