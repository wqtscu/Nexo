package org.nexo.field

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun ScreenHeader(
    book: Notebook,
    title: String,
    dismiss: String? = null,
    action: @Composable RowScope.() -> Unit = {},
) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 6.dp).heightIn(min = 60.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (dismiss != null) TextButton(onClick = book::back, enabled = !book.busy) {
            Text(dismiss)
        } else IconButton(onClick = book::back, enabled = !book.busy) {
            Icon(painterResource(R.drawable.ic_back), "返回")
        }
        Text(title, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
        action()
    }
}

@Composable
private fun Field(
    label: String,
    value: String,
    enabled: Boolean,
    lines: Int = 1,
    maxLines: Int = 1,
    hint: String? = null,
    focus: Boolean = false,
    requester: FocusRequester = remember { FocusRequester() },
    next: FocusRequester? = null,
    title: Boolean = false,
    importing: Boolean = false,
    trailing: @Composable (() -> Unit)? = null,
    change: (String) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val singleLine = maxLines == 1
    val style = when {
        title -> MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold)
        singleLine -> MaterialTheme.typography.bodyMedium
        else -> MaterialTheme.typography.bodyLarge
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!title && !singleLine && !importing) {
            Text(label, style = MaterialTheme.typography.titleMedium, color = colors.primary, fontWeight = FontWeight.Bold)
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            if (singleLine) {
                Icon(painterResource(R.drawable.ic_folder), null, tint = colors.primary)
                Spacer(Modifier.width(10.dp))
            }
            BasicTextField(
                value = value, onValueChange = change, enabled = enabled, singleLine = singleLine,
                minLines = lines, maxLines = maxLines, textStyle = style.copy(color = colors.onSurface),
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false,
                    imeAction = if (next != null) ImeAction.Next else ImeAction.Default),
                keyboardActions = KeyboardActions(onNext = { next?.requestFocus() }),
                cursorBrush = SolidColor(colors.primary),
                modifier = Modifier.weight(1f).heightIn(min = 48.dp).focusRequester(requester)
                    .semantics { contentDescription = label }
                    .then(if (importing) Modifier.background(colors.secondaryContainer, RoundedCornerShape(16.dp))
                        .padding(16.dp) else Modifier),
                decorationBox = { input ->
                    Box(contentAlignment = if (lines == 1) Alignment.CenterStart else Alignment.TopStart) {
                        if (value.isEmpty()) Text(hint ?: label, style = style, color = colors.onSurfaceVariant)
                        input()
                    }
                },
            )
            trailing?.invoke()
        }
    }
    if (focus) LaunchedEffect(requester) { requester.requestFocus() }
}

@Composable
private fun TemplateMenu(book: Notebook) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { expanded = true }, enabled = !book.busy) {
            Icon(painterResource(book.capture?.icon ?: R.drawable.ic_note), null, Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text(book.capture?.title ?: "自由记录")
            Spacer(Modifier.width(6.dp))
            Icon(painterResource(R.drawable.ic_chevron), "选择模板", Modifier.size(18.dp).rotate(90f))
        }
        DropdownMenu(expanded, { expanded = false }, modifier = Modifier.protectPreview()) {
            for (template in listOf(null) + Capture.entries) {
                DropdownMenuItem(
                    text = { Text(template?.title ?: "自由记录") },
                    trailingIcon = {
                        if (template == book.capture) Icon(painterResource(R.drawable.ic_check), "已选")
                    },
                    onClick = { book.chooseTemplate(template); expanded = false },
                )
            }
        }
    }
}

@Composable
private fun ProjectMenu(projects: List<String>, enabled: Boolean, choose: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { expanded = true }, enabled = enabled) {
            Icon(painterResource(R.drawable.ic_chevron), "选择已有项目", Modifier.rotate(90f))
        }
        DropdownMenu(expanded, { expanded = false }, modifier = Modifier.protectPreview()) {
            for (project in projects) {
                DropdownMenuItem(
                    text = { Text(project, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                    onClick = { choose(project); expanded = false },
                )
            }
        }
    }
}

@Composable
internal fun TextImport(book: Notebook, text: String, modifier: Modifier) {
    val context = LocalContext.current
    Column(modifier) {
        ScreenHeader(book, "导入文字", dismiss = "取消")
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text("粘贴获准使用的现场笔记、组会或报告转写稿。请先去掉不宜保留的姓名与未公开内容。")
            Field("原文", text, !book.busy, lines = 5, maxLines = 12, importing = true, hint = "在这里粘贴或输入文字") {
                book.importText = it
            }
            Button(onClick = { pasteFromDesktop(context, book, appendToImport = true) }, enabled = !book.busy) {
                Icon(painterResource(R.drawable.ic_paste), null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("粘贴")
            }
            Caption("普通文字会完整放入「观察」，首行用作标题。桌面建议将匹配原记录。核对并保存后才会写入本机。")
        }
        Box(Modifier.padding(horizontal = 22.dp, vertical = 10.dp)) {
            PrimaryAction("核对草稿", R.drawable.ic_check, text.isNotBlank() && !book.busy) { book.paste(text) }
        }
    }
}

@Composable
internal fun Editor(book: Notebook, draft: FieldRecord, modifier: Modifier) {
    val enabled = !book.busy
    val problem = remember(draft) { draft.sizeProblem() }
    val canSave = enabled && problem == null && draft.title.isNotBlank() && draft.hasEdits(book.selected)
    val projects = remember(book.records) { book.records.projects().keys.filter { it.isNotEmpty() } }
    val capture = book.capture
    val focus = book.focusField
    val focusTitle = remember(draft.id) { draft.title.isBlank() && focus == null }
    val observation = remember(draft.id) { FocusRequester() }
    val title = if (draft.createdAt == 0L) "新建记录" else "编辑记录"
    Column(modifier) {
        ScreenHeader(book, title, dismiss = "取消") {
            TextButton(
                enabled = canSave,
                onClick = book::saveDraft,
            ) {
                Text(
                    if (enabled) "保存" else "保存中",
                    color = if (canSave) MaterialTheme.colorScheme.secondary
                        else MaterialTheme.colorScheme.onSurface.copy(alpha = .38f),
                    fontWeight = FontWeight.Bold,
                )
            }
        }
        if (problem != null) {
            Text(
                problem,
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
            TemplateMenu(book)
            Field("标题（必填）", draft.title, enabled, title = true, maxLines = 4, hint = capture?.titleHint ?: "标题",
                focus = focusTitle) {
                book.draft = draft.copy(title = it)
            }
            Caption("只需填写标题，其他内容可以稍后补。")
            Field("项目或批次", draft.project, enabled, next = observation,
                focus = focus == MissingField.Project, trailing = if (projects.isEmpty()) null else {
                    { ProjectMenu(projects, enabled) { book.draft = draft.copy(project = it) } }
                }) {
                book.draft = draft.copy(project = it)
            }
            HorizontalDivider()
            Field("观察", draft.observation, enabled, lines = 2, maxLines = 10, requester = observation,
                hint = capture?.observation ?: MissingField.Observation.prompt, focus = focus == MissingField.Observation) {
                book.draft = draft.copy(observation = it)
            }
            Field("判断依据", draft.reason, enabled, lines = 2, maxLines = 10,
                hint = capture?.reason ?: MissingField.Reason.prompt, focus = focus == MissingField.Reason) {
                book.draft = draft.copy(reason = it)
            }
            Field("下一步", draft.next, enabled, lines = 2, maxLines = 10,
                hint = capture?.next ?: MissingField.Next.prompt, focus = focus == MissingField.Next) {
                book.draft = draft.copy(next = it)
            }
            HorizontalDivider()
            Text(
                "仅保存在本机，不自动备份或同步。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
internal fun RecordSection(label: String, value: String) {
    if (value.isBlank()) return
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold)
        Text(value, style = MaterialTheme.typography.bodyLarge, lineHeight = 26.sp)
    }
}

@Composable
private fun NextStep(value: String) {
    if (value.isBlank()) return
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(18.dp))
        .padding(18.dp)) {
        RecordSection("下一步", value)
    }
}

@Composable
internal fun SuggestionEditor(book: Notebook, draft: DesktopPaste.Suggestion, modifier: Modifier) {
    val record = draft.original
    val colors = MaterialTheme.colorScheme
    Column(modifier) {
        ScreenHeader(book, "桌面建议", dismiss = "取消") {
            TextButton(onClick = book::confirmSuggestion, enabled = !book.busy && draft.problem == null) {
                Text(if (book.busy) "保存中" else "确认追加", fontWeight = FontWeight.Bold)
            }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(20.dp)) {
            Text(record.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(8.dp))
            if (record.project.isNotBlank()) Caption(record.project)
            Text(record.status, style = MaterialTheme.typography.bodyMedium, color = colors.primary)
            if (listOf(record.observation, record.reason, record.next).any { it.isNotBlank() }) {
                var expanded by rememberSaveable(record.id) { mutableStateOf(false) }
                Spacer(Modifier.height(16.dp))
                Surface(shape = RoundedCornerShape(16.dp), color = colors.secondaryContainer) {
                    Column(Modifier.fillMaxWidth()) {
                        TextButton(onClick = { expanded = !expanded }, modifier = Modifier.fillMaxWidth()) {
                            Text("核对原记录", Modifier.weight(1f).padding(start = 8.dp))
                            Icon(painterResource(R.drawable.ic_chevron), if (expanded) "收起" else "展开",
                                Modifier.rotate(if (expanded) 90f else 0f))
                        }
                        if (expanded) SelectionContainer {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                RecordSection("观察", record.observation)
                                RecordSection("判断依据", record.reason)
                                RecordSection("原下一步", record.next)
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(20.dp))
            Field("追加到「下一步」", draft.text, !book.busy, lines = 2, maxLines = 10, hint = "填写建议") {
                book.suggestion = draft.copy(text = it)
            }
            Spacer(Modifier.height(8.dp))
            Text(
                draft.problem ?: "请先核对建议来源。追加后保留原文和复核状态。",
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
            IconButton(enabled = !book.busy, onClick = { book.openPreview(record) }) {
                Icon(painterResource(R.drawable.ic_share), "分享预览")
            }
            TextButton(enabled = !book.busy, onClick = { book.edit(record) }) { Text("编辑") }
        }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(22.dp)) {
            SelectionContainer {
                Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(record.status, style = MaterialTheme.typography.labelLarge,
                            color = if (record.reviewed) colors.onSurfaceVariant else colors.primary)
                        Headline(record.title)
                        if (record.project.isNotBlank()) Caption(record.project)
                        Caption("更新于 ${formatTime(record.updatedAt)}")
                    }
                    HorizontalDivider()
                    if (book.pendingOnly) NextStep(record.next)
                    RecordSection("观察", record.observation)
                    RecordSection("判断依据", record.reason)
                    if (!book.pendingOnly) NextStep(record.next)
                }
            }
            record.missingField?.let { missing ->
                Spacer(Modifier.height(22.dp))
                Column(
                    Modifier.fillMaxWidth().background(colors.secondaryContainer, RoundedCornerShape(16.dp))
                        .clickable(enabled = !book.busy, role = Role.Button) { book.edit(record, missing) }.padding(16.dp),
                ) {
                    Text("补充${missing.label}", fontWeight = FontWeight.Bold, color = colors.primary)
                    Spacer(Modifier.height(8.dp))
                    Text(missing.prompt)
                }
            }
        }
        HorizontalDivider()
        BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)) {
            val stacked = maxWidth < 270.dp || LocalDensity.current.fontScale > 1f
            val review: @Composable () -> Unit = {
                TextButton(
                    enabled = !book.busy, onClick = { book.toggleReview(record) },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp), shape = RoundedCornerShape(16.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                ) { Text(if (record.reviewed) "移回待跟进" else "标记已复核", fontSize = 16.sp) }
            }
            val ask: @Composable () -> Unit = {
                PrimaryAction("请桌面核查", R.drawable.ic_desktop, !book.busy) {
                    book.openPreview(record, record.defaultQuestion)
                }
            }
            if (stacked) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    review()
                    ask()
                }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(Modifier.weight(0.85f)) { review() }
                    Box(Modifier.weight(1.15f)) { ask() }
                }
            }
        }
    }
}

@Composable
private fun HandoffOptions(book: Notebook, record: FieldRecord, question: DesktopQuestion?) {
    val colors = MaterialTheme.colorScheme
    var expanded by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { expanded = true }) {
            Text(question?.label ?: "仅记录")
            Spacer(Modifier.width(6.dp))
            Icon(painterResource(R.drawable.ic_chevron), "交接内容", Modifier.size(18.dp).rotate(90f))
        }
        DropdownMenu(expanded, { expanded = false }, modifier = Modifier.protectPreview()) {
            for (option in listOf(null) + DesktopQuestion.entries) {
                DropdownMenuItem(
                    text = { Text(option?.label ?: "仅记录") },
                    trailingIcon = { if (option == question) Icon(painterResource(R.drawable.ic_check), "已选") },
                    onClick = {
                        book.question = option
                        expanded = false
                    },
                )
            }
        }
    }
    if (question != null) {
        Column(Modifier.fillMaxWidth().background(colors.secondaryContainer, RoundedCornerShape(16.dp)).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(question.text, lineHeight = 25.sp)
            Caption(if (question == DesktopQuestion.ProjectHistory)
                "请先在桌面选好项目，再粘贴发送。手机的项目名不会切换桌面项目。"
            else "问题会另起一行，放在记录之后。粘贴到桌面新对话并附上数据。收到回复后，选「复制到手机」，回到「跟进」粘贴。")
        }
    }
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Headline(record.title)
                if (record.project.isNotBlank()) Caption(record.project)
                Caption(record.status)
            }
            HorizontalDivider()
            RecordSection("观察", record.observation)
            RecordSection("判断依据", record.reason)
            RecordSection("下一步", record.next)
        }
    }
    Caption("分享内容含记录编号和更新时间，供桌面建议匹配原记录。")
}

@Composable
internal fun SharePreview(book: Notebook, record: FieldRecord, modifier: Modifier) {
    val context = LocalContext.current
    val question = book.question
    val plain = remember(record, question) { record.handoff(question) }
    val tooLong = plain.length > DESKTOP_TEXT_LIMIT
    val allowed = question == null || !tooLong
    var raw by rememberSaveable(record.id) { mutableStateOf(false) }
    var copied by remember(record, question) { mutableStateOf(false) }
    Column(modifier) {
        ScreenHeader(book, if (question == null) "分享预览" else "请桌面核查", dismiss = "关闭") {
            TextButton(onClick = { raw = !raw }) { Text(if (raw) "预览" else "原文") }
        }
        key(raw) {
            Column(
                Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                if (tooLong) {
                    val tip = if (allowed) "仍可分享全文，请精简后再交接。" else "请精简后再核查，或选择「仅记录」分享全文。"
                    Text("超过桌面上限（$DESKTOP_TEXT_LIMIT 个 UTF-16 单元）。$tip", color = MaterialTheme.colorScheme.error)
                }
                if (raw) {
                    SelectionContainer { Text(plain, lineHeight = 26.sp) }
                } else {
                    HandoffOptions(book, record, question)
                }
            }
        }
        HorizontalDivider()
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(Modifier.weight(1f)) {
                val label = if (copied) "已复制" else if (question == null) "复制记录" else "复制记录和问题"
                PrimaryAction(label, if (copied) R.drawable.ic_check else R.drawable.ic_copy, allowed) {
                    copied = copyRecord(context, book, plain)
                }
            }
            OutlinedIconButton(onClick = { shareText(context, book, plain) }, enabled = allowed,
                modifier = Modifier.size(52.dp)) {
                Icon(painterResource(R.drawable.ic_share), if (question == null) "分享这条记录" else "分享记录和问题")
            }
        }
    }
}
