package org.nexo.field

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val dateLabel = DateTimeFormatter.ofPattern("yyyy年M月d日")
private val timeLabel = DateTimeFormatter.ofPattern("HH:mm")
private fun Long.localTime() = Instant.ofEpochMilli(this).atZone(ZoneId.systemDefault())
internal fun formatTime(value: Long): String = value.localTime().let {
    "${it.format(dateLabel)}  ${it.format(timeLabel)}"
}

@Composable
private fun ListHeader(book: Notebook, projectIndex: Boolean) {
    val colors = MaterialTheme.colorScheme
    val hasRows = !book.loadFailed && book.records.isNotEmpty()
    Row(
        Modifier.fillMaxWidth().padding(start = if (book.project == null) 20.dp else 4.dp, end = 6.dp)
            .heightIn(min = 60.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (book.project != null) {
            IconButton(onClick = { book.openProject(null) }, enabled = !book.busy) {
                Icon(painterResource(R.drawable.ic_back), "返回项目列表")
            }
            Text("项目记录", style = MaterialTheme.typography.titleMedium)
        } else {
            Headline(book.tab.label)
        }
        Spacer(Modifier.weight(1f))
        if (hasRows && book.project == null &&
            (book.tab != Tab.Follow || book.records.any { !it.reviewed } || book.searching)) {
            IconButton(onClick = { if (book.searching) book.stopSearch() else book.searching = true }) {
                if (book.searching) Icon(painterResource(R.drawable.ic_close), "结束查找")
                else Icon(painterResource(R.drawable.ic_search), if (projectIndex) "查找项目" else "查找记录")
            }
        }
        IconButton(onClick = { book.guide = true }, enabled = !book.busy) {
            Icon(painterResource(R.drawable.ic_help), "使用帮助", tint = colors.primary)
        }
        if (hasRows && book.tab == Tab.Field) {
            IconButton(onClick = { book.newRecord() }, enabled = !book.busy) {
                Icon(painterResource(R.drawable.ic_add), "新建记录", tint = colors.primary)
            }
        }
    }
    if (book.searching) {
        val focus = remember { FocusRequester() }
        OutlinedTextField(
            value = book.query, onValueChange = { book.query = it },
            placeholder = { Text(if (projectIndex) "搜索项目或批次" else "搜索项目、观察或依据") },
            singleLine = true, shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).focusRequester(focus),
        )
        LaunchedEffect(Unit) { focus.requestFocus() }
    }
}

@Composable
internal fun Navigation(book: Notebook, wide: Boolean) {
    val colors = MaterialTheme.colorScheme
    if (!wide) HorizontalDivider()
    val shape = RoundedCornerShape(50)
    Row(
        if (wide) Modifier.padding(vertical = 8.dp).clip(shape).background(colors.surfaceContainerHigh).padding(4.dp)
        else Modifier.fillMaxWidth().padding(vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Tab.entries.forEach { tab ->
            val selected = book.tab == tab
            val icon = when (tab) {
                Tab.Field -> R.drawable.ic_field
                Tab.Follow -> R.drawable.ic_note
                Tab.Projects -> R.drawable.ic_folder
            }
            val target = (if (wide) Modifier.widthIn(min = 108.dp) else Modifier.weight(1f))
                .heightIn(min = 48.dp).clip(shape)
                .then(if (selected && wide) Modifier.background(colors.secondaryContainer) else Modifier)
                .selectable(selected, enabled = !book.busy, role = Role.Tab) { book.switchTab(tab) }
            CompositionLocalProvider(LocalContentColor provides if (selected) colors.primary else colors.onSurfaceVariant) {
                if (wide) {
                    Row(target.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center) {
                        Icon(painterResource(icon), null)
                        Spacer(Modifier.width(8.dp))
                        Text(tab.label, fontWeight = FontWeight.SemiBold)
                    }
                } else {
                    Column(target.padding(vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Icon(painterResource(icon), null)
                        Text(tab.label, style = MaterialTheme.typography.labelMedium,
                            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal)
                    }
                }
            }
        }
    }
}

@Composable
internal fun Headline(text: String) {
    Text(text, modifier = Modifier.semantics { heading() },
        style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
}

@Composable
internal fun Caption(text: String) {
    Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
}

@Composable
internal fun PrimaryAction(label: String, icon: Int, enabled: Boolean = true, action: () -> Unit) {
    Button(
        onClick = action, enabled = enabled, shape = RoundedCornerShape(50),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
    ) {
        Icon(painterResource(icon), null, Modifier.size(21.dp))
        Spacer(Modifier.width(8.dp))
        Text(label, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun Welcome(book: Notebook) {
    val ink = MaterialTheme.colorScheme.primary
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(26.dp)).background(
        Brush.linearGradient(listOf(ink.copy(alpha = .13f), ink.copy(alpha = .045f))),
    )) {
        SignalDrawing()
        Column(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 10.dp)) {
            Headline("先记下这一刻")
            Spacer(Modifier.height(8.dp))
            Text("一句话就能保存。回到电脑前，再对照数据，看看判断是否站得住。", style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(16.dp))
            PrimaryAction("新建记录", R.drawable.ic_add, !book.busy) { book.newRecord() }
            TextButton(onClick = { book.guide = true }, modifier = Modifier.fillMaxWidth()) {
                Icon(painterResource(R.drawable.ic_field), null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("查看交接示例")
            }
        }
    }
}

@Composable
private fun ActionRow(title: String, subtitle: String, icon: Int, latest: String? = null, onOpen: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen).padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(44.dp).background(colors.secondaryContainer, CircleShape), contentAlignment = Alignment.Center) {
            Icon(painterResource(icon), null, tint = colors.primary)
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(3.dp))
            Text(subtitle, style = MaterialTheme.typography.bodyMedium,
                color = if (latest == null) colors.onSurfaceVariant else colors.primary)
            if (latest != null) {
                Spacer(Modifier.height(4.dp))
                Text("最近 · $latest", style = MaterialTheme.typography.bodyMedium,
                    maxLines = 2, overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant)
            }
        }
        Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(18.dp), tint = colors.outline)
    }
    HorizontalDivider(Modifier.padding(start = 58.dp))
}

internal val Capture.icon: Int get() = when (this) {
    Capture.Observation -> R.drawable.ic_experiment
    Capture.Incident -> R.drawable.ic_incident
    Capture.Meeting -> R.drawable.ic_meeting
    Capture.Conference -> R.drawable.ic_conference
}

@Composable
private fun CaptureActions(book: Notebook) {
    val firstUse = book.records.isEmpty()
    val colors = MaterialTheme.colorScheme
    if (firstUse) {
        Welcome(book)
        Spacer(Modifier.height(16.dp))
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("快速开始", modifier = Modifier.weight(1f).semantics { heading() },
            style = if (firstUse) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold)
        TextButton(onClick = { book.importText = "" }, enabled = !book.busy) {
            Icon(painterResource(R.drawable.ic_paste), null, Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text("导入文字")
        }
    }
    if (!firstUse && LocalDensity.current.fontScale <= 1f) {
        Row(Modifier.fillMaxWidth().background(colors.secondaryContainer, RoundedCornerShape(18.dp))) {
            Capture.entries.forEach { choice ->
                Column(
                    Modifier.weight(1f).heightIn(min = 72.dp)
                        .clickable(enabled = !book.busy, role = Role.Button) { book.newRecord(template = choice) }
                        .padding(vertical = 10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
                ) {
                    Icon(painterResource(choice.icon), null, tint = colors.primary)
                    Spacer(Modifier.height(6.dp))
                    Text(choice.title, style = MaterialTheme.typography.labelMedium)
                }
            }
        }
    } else {
        Capture.entries.forEach { choice ->
            ActionRow(choice.title, choice.subtitle, choice.icon) { book.newRecord(template = choice) }
        }
    }
    if (firstUse) {
        Spacer(Modifier.height(16.dp))
        Caption("仅保存在本机，不自动备份或同步。")
    }
}

@Composable
private fun FollowActions(book: Notebook) {
    val context = LocalContext.current
    Column(
        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(20.dp))
            .padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("接收桌面建议", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Caption("把桌面回复下「复制到手机」的内容粘贴到这里。核对后，建议会追加到原记录的「下一步」。")
        Button(onClick = { pasteFromDesktop(context, book) }, enabled = !book.busy,
            modifier = Modifier.heightIn(min = 48.dp)) {
            Icon(painterResource(R.drawable.ic_paste), null, Modifier.size(20.dp))
            Spacer(Modifier.width(8.dp))
            Text("粘贴桌面建议或文字")
        }
    }
}

@Composable
private fun ProjectActions(book: Notebook) {
    val project = book.project
    if (project == null && book.records.isNotEmpty()) return
    if (project == null) {
        Icon(painterResource(R.drawable.ic_folder), null, Modifier.size(46.dp), tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(12.dp))
        Headline("把实验和讨论放在一起")
        Spacer(Modifier.height(8.dp))
        Caption("填写相同的项目或批次，就能在这里查看相关记录和待跟进的问题。")
    } else {
        Headline(project.ifEmpty { "未归档" })
        if (project.isEmpty()) Caption("编辑记录并补上项目或批次，即可归档。")
    }
    Spacer(Modifier.height(16.dp))
    val label = if (project.isNullOrEmpty()) "新建记录" else "继续记录此项目"
    PrimaryAction(label, R.drawable.ic_add, !book.busy) { book.newRecord() }
    if (project != null) {
        Row(
            Modifier.fillMaxWidth().toggleable(book.projectPending, enabled = !book.busy, role = Role.Switch) {
                book.projectPending = it
                book.selectedId = null
            }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("只看待跟进", Modifier.weight(1f))
            Switch(checked = book.projectPending, onCheckedChange = null, enabled = !book.busy)
        }
    }
}

@Composable
internal fun RecordList(book: Notebook, modifier: Modifier, wide: Boolean) {
    val query = book.query.trim()
    val tab = book.tab
    val project = book.project
    val projectIndex = tab == Tab.Projects && project == null
    val records = book.records
    val pending = book.pendingOnly
    val visible = remember(records, tab, project, pending, query) {
        if (projectIndex) emptyList() else records.filter {
            (project == null || it.projectKey == project) && (!pending || !it.reviewed) && it.matches(query)
        }
    }
    val groups = remember(records, projectIndex, query) {
        if (projectIndex) records.projects(query).entries.toList() else emptyList()
    }
    val days = remember(visible, project) {
        if (project == null) visible.groupBy { it.updatedAt.localTime().toLocalDate() }.toSortedMap(reverseOrder())
        else emptyMap()
    }
    Column(modifier) {
        ListHeader(book, projectIndex)
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            when {
                book.loadFailed -> Column(Modifier.padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Headline("暂时无法打开记录")
                    Caption("原文件已保留。请解锁设备后重新读取。")
                    TextButton(onClick = book::load) { Text("重新读取") }
                }
                records.isEmpty() && book.busy -> CircularProgressIndicator()
                else -> key(tab, project, query, pending) {
                    var revealed by remember { mutableStateOf<String?>(null) }
                    val row: @Composable (FieldRecord) -> Unit = { record ->
                        val selected = wide && book.selectedId == record.id
                        Entry(record, selected, query, pending, project != null,
                            swipe = tab != Tab.Projects, enabled = !book.busy,
                            revealed = revealed == record.id,
                            reveal = { revealed = if (it) record.id else null },
                            review = {
                                revealed = null
                                book.toggleReview(record, fromList = true)
                            },
                            onOpen = {
                                if (revealed != null) revealed = null else book.selectedId = record.id
                            })
                    }
                    LazyColumn(
                        Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 28.dp),
                    ) {
                        item {
                            Column {
                                if (query.isEmpty()) {
                                    when (tab) {
                                        Tab.Field -> CaptureActions(book)
                                        Tab.Follow -> FollowActions(book)
                                        Tab.Projects -> ProjectActions(book)
                                    }
                                } else Caption(if (projectIndex) "找到 ${groups.size} 个项目" else "找到 ${visible.size} 条记录")
                            }
                        }
                        if (visible.isEmpty() && groups.isEmpty()) {
                            item {
                                Column(Modifier.padding(vertical = 30.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    when {
                                        query.isNotEmpty() -> Caption(if (projectIndex) "没有匹配的项目，试试其他项目名或批次。"
                                            else "没有匹配的记录，试试其他关键词。")
                                        tab == Tab.Follow -> {
                                            Text("暂无待跟进事项", style = MaterialTheme.typography.titleMedium)
                                            Caption("新建的现场记录会出现在这里。")
                                        }
                                        project != null -> Caption(if (pending) "暂无待跟进事项" else "此处已没有记录")
                                    }
                                }
                            }
                        }
                        if (projectIndex) {
                            items(groups, key = { "project:" + it.key }) { (name, grouped) ->
                                ActionRow(
                                    title = name.ifEmpty { "未归档" },
                                    subtitle = "${grouped.size} 条记录  ·  ${grouped.count { !it.reviewed }} 条待跟进",
                                    latest = grouped.first().title,
                                    icon = if (name.isEmpty()) R.drawable.ic_field else R.drawable.ic_folder,
                                ) { if (!book.busy) book.openProject(name) }
                            }
                        } else if (project != null) {
                            items(visible, key = { it.id }) { row(it) }
                        } else {
                            days.forEach { (day, entries) ->
                                item(key = "day:$day") {
                                    Text(day.format(dateLabel), Modifier.padding(top = 22.dp, bottom = 4.dp).semantics { heading() },
                                        style = MaterialTheme.typography.labelLarge,
                                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = .75f))
                                }
                                items(entries, key = { it.id }) { row(it) }
                            }
                        }
                    }
                }
            }
        }
    }
}

// A swipe only reveals the action. Even a full swipe requires an explicit confirmation tap.
@Composable
private fun Entry(
    record: FieldRecord, selected: Boolean, query: String, pending: Boolean, showDate: Boolean,
    swipe: Boolean, enabled: Boolean, revealed: Boolean, reveal: (Boolean) -> Unit,
    review: () -> Unit, onOpen: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val density = LocalDensity.current
    val large = density.fontScale >= 1.3f
    val label = if (record.reviewed) "移回跟进" else "标记已复核"
    val width = if (large) 148.dp else 116.dp
    val translation by animateDpAsState(if (revealed) width else 0.dp, label = "review")
    var distance by remember { mutableFloatStateOf(0f) }
    val drag = rememberDraggableState { distance += it }
    val action = if (swipe && enabled) Modifier.draggable(
        state = drag, orientation = Orientation.Horizontal,
        onDragStarted = { distance = 0f },
        onDragStopped = {
            val threshold = with(density) { 32.dp.toPx() }
            if (distance < -threshold) reveal(true) else if (distance > threshold) reveal(false)
        },
    ).semantics { customActions = listOf(CustomAccessibilityAction(label) { review(); true }) } else Modifier

    Box(Modifier.fillMaxWidth().clipToBounds()) {
        if (revealed) {
            Box(Modifier.matchParentSize(), contentAlignment = Alignment.CenterEnd) {
                Box(Modifier.width(width).fillMaxHeight().background(colors.primary)
                    .clickable(enabled = enabled, role = Role.Button, onClick = review).padding(8.dp),
                    contentAlignment = Alignment.Center) {
                    Text(label, color = colors.onPrimary, style = MaterialTheme.typography.labelLarge)
                }
            }
        }
        Row(
            Modifier.padding(end = translation).fillMaxWidth()
                .background(if (selected) colors.secondaryContainer else colors.surface)
                .then(action).clickable(enabled = enabled, role = Role.Button, onClick = onOpen)
                .padding(vertical = 15.dp, horizontal = if (selected) 10.dp else 0.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val summary = remember(record, query, pending) { record.excerpt(query, pending) }
            val updated = record.updatedAt.localTime()
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (showDate) Caption(updated.format(dateLabel))
                Text(record.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
                    maxLines = if (large) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
                if (summary.isNotBlank()) {
                    Text(summary, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant,
                        maxLines = if (large) 4 else 2, overflow = TextOverflow.Ellipsis)
                }
                val metadata = listOfNotNull(
                    record.status.takeUnless { pending }, record.projectKey.takeIf { it.isNotEmpty() }, updated.format(timeLabel),
                )
                Text(metadata.joinToString(if (large) "\n" else "  ·  "), style = MaterialTheme.typography.labelMedium,
                    maxLines = if (large) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis,
                    color = if (record.reviewed) colors.onSurfaceVariant else colors.primary)
            }
            if (!revealed) Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(18.dp), tint = colors.outline)
        }
    }
    HorizontalDivider()
}
