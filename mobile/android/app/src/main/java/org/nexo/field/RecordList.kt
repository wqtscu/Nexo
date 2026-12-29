package org.nexo.field

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

internal fun formatTime(value: Long): String = Instant.ofEpochMilli(value)
    .atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("yyyy.MM.dd  HH:mm"))

@Composable
private fun ListHeader(book: Notebook, projectIndex: Boolean) {
    Row(
        Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp).heightIn(min = 62.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (book.project == null) {
            Box(Modifier.size(30.dp).clip(RoundedCornerShape(8.dp)).background(Color(0xFF101938))) {
                Image(painterResource(R.drawable.nexo_foreground), null, Modifier.fillMaxSize().scale(1.25f))
            }
            Spacer(Modifier.width(10.dp))
            Text("Nexo", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        } else {
            IconButton(onClick = { book.openProject(null) }, enabled = !book.busy) {
                Icon(painterResource(R.drawable.ic_back), "返回项目列表")
            }
            Text("项目", style = MaterialTheme.typography.titleMedium)
        }
        Spacer(Modifier.weight(1f))
        if (book.records.isNotEmpty()) {
            IconButton(onClick = { if (book.searching) book.stopSearch() else book.searching = true }) {
                if (book.searching) Icon(painterResource(R.drawable.ic_close), "结束查找")
                else Icon(painterResource(R.drawable.ic_search), if (projectIndex) "查找项目" else "查找记录")
            }
        }
        IconButton(onClick = { book.guide = true }, enabled = !book.busy) {
            Icon(painterResource(R.drawable.ic_help), "帮助与交接示例")
        }
    }
    if (book.searching) {
        val focus = remember { FocusRequester() }
        OutlinedTextField(
            value = book.query, onValueChange = { book.query = it },
            placeholder = { Text(if (projectIndex) "搜索项目或批次" else "查找标题、批次或内容") },
            singleLine = true, shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)
                .focusRequester(focus),
        )
        LaunchedEffect(Unit) { focus.requestFocus() }
    }
}

@Composable
private fun Navigation(book: Notebook) {
    val colors = MaterialTheme.colorScheme
    HorizontalDivider()
    NavigationBar(containerColor = colors.surface, windowInsets = WindowInsets(0, 0, 0, 0)) {
        Tab.entries.forEach { tab ->
            val icon = when (tab) {
                Tab.Field -> R.drawable.ic_field
                Tab.Follow -> R.drawable.ic_note
                Tab.Projects -> R.drawable.ic_folder
            }
            NavigationBarItem(
                selected = book.tab == tab, onClick = { book.switchTab(tab) }, enabled = !book.busy,
                icon = { Icon(painterResource(icon), null) },
                label = { Text(tab.label) },
                colors = NavigationBarItemDefaults.colors(selectedTextColor = colors.primary),
            )
        }
    }
}

@Composable
internal fun Headline(text: String) {
    Text(
        text, modifier = Modifier.semantics { heading() },
        style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold,
    )
}

@Composable
internal fun Caption(text: String) {
    Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
}

@Composable
internal fun PrimaryAction(label: String, icon: Int, enabled: Boolean = true, action: () -> Unit) {
    Button(
        onClick = action, enabled = enabled, shape = RoundedCornerShape(16.dp),
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
    ) {
        Icon(painterResource(icon), null, Modifier.size(21.dp))
        Spacer(Modifier.width(8.dp))
        Text(label, style = MaterialTheme.typography.titleMedium)
    }
}

@Composable
private fun Welcome(book: Notebook) {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(26.dp)).background(MaterialTheme.colorScheme.secondaryContainer)
            .padding(start = 20.dp, end = 20.dp, top = 10.dp, bottom = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Image(painterResource(R.drawable.field_journal), null, Modifier.height(116.dp))
        Headline("先记下这一刻")
        Spacer(Modifier.height(8.dp))
        Text(
            "留住实验中的变化和讨论里的疑问，回到桌面再用原始数据核查。",
            style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center,
            color = MaterialTheme.colorScheme.onSecondaryContainer,
        )
        Spacer(Modifier.height(18.dp))
        PrimaryAction("新建记录", R.drawable.ic_add, !book.busy) { book.newRecord() }
        TextButton(onClick = { book.guide = true }) { Text("查看交接示例") }
    }
}

@Composable
private fun ActionRow(title: String, subtitle: String, icon: Int, latest: String? = null, onOpen: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen).padding(vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier.size(44.dp).background(colors.secondaryContainer, RoundedCornerShape(14.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(icon), null, tint = colors.primary)
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(3.dp))
            Caption(subtitle)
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

@Composable
private fun CaptureActions(book: Notebook) {
    val firstUse = book.records.isEmpty()
    var expanded by rememberSaveable { mutableStateOf(false) }
    if (firstUse) {
        Welcome(book)
    } else {
        Headline("现场记录")
        Spacer(Modifier.height(14.dp))
        PrimaryAction("新建记录", R.drawable.ic_add, !book.busy) { book.newRecord() }
    }
    Row(
        Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        if (firstUse) {
            Text("快速开始", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
        } else {
            TextButton(onClick = { expanded = !expanded }, modifier = Modifier.weight(1f)) {
                Text(if (expanded) "收起模板" else "快速开始")
            }
        }
        TextButton(onClick = { book.importText = "" }, enabled = !book.busy, modifier = Modifier.weight(1f)) {
            Icon(painterResource(R.drawable.ic_paste), null, Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text("导入文字")
        }
    }
    if (firstUse || expanded) {
        Capture.entries.forEach { choice ->
            val icon = when (choice) {
                Capture.Observation -> R.drawable.ic_experiment
                Capture.Incident -> R.drawable.ic_incident
                Capture.Meeting -> R.drawable.ic_meeting
                Capture.Conference -> R.drawable.ic_conference
            }
            ActionRow(choice.title, choice.subtitle, icon) { book.newRecord(template = choice) }
        }
    }
    if (!firstUse) {
        Spacer(Modifier.height(16.dp))
        Text("最近记录", style = MaterialTheme.typography.titleMedium)
    }
}

@Composable
private fun FollowActions(book: Notebook, count: Int) {
    val context = LocalContext.current
    Headline("跟进")
    Spacer(Modifier.height(8.dp))
    Caption("核对后追加到原记录的「下一步」。普通文字会生成一份新草稿。")
    Spacer(Modifier.height(16.dp))
    PrimaryAction("粘贴桌面建议或文字", R.drawable.ic_paste, !book.busy) {
        pasteFromDesktop(context, book)
    }
    Spacer(Modifier.height(12.dp))
    Text("还有 $count 条待跟进", style = MaterialTheme.typography.titleMedium)
}

@Composable
private fun ProjectActions(book: Notebook) {
    val project = book.project
    Headline(project?.ifEmpty { "未归档" } ?: "项目")
    Spacer(Modifier.height(8.dp))
    Caption(when (project) {
        null -> "同名项目或批次的记录放在一起，方便接着上次的判断往下做。"
        "" -> "编辑记录，填写「项目或批次」就能归档。"
        else -> "继续记录时会自动填入这个项目。"
    })
    if (project != null || book.records.isEmpty()) {
        Spacer(Modifier.height(16.dp))
        val label = if (project.isNullOrEmpty()) "新建记录" else "继续记录此项目"
        PrimaryAction(label, R.drawable.ic_add, !book.busy) { book.newRecord() }
    }
}

@Composable
private fun StatusFilter(book: Notebook) {
    val follow = book.tab == Tab.Follow
    val second = if (follow) book.showReviewed else book.projectPending
    fun choose(value: Boolean) {
        if (follow) book.showReviewed = value else book.projectPending = value
        book.selectedId = null
    }
    Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        FilterChip(!second, { choose(false) }, { Text(if (follow) "待跟进" else "全部") }, enabled = !book.busy)
        FilterChip(second, { choose(true) }, { Text(if (follow) "已复核" else "待跟进") }, enabled = !book.busy)
    }
}

@Composable
internal fun RecordList(book: Notebook, modifier: Modifier, wide: Boolean) {
    val query = book.query.trim()
    val tab = book.tab
    val project = book.project
    val projectIndex = tab == Tab.Projects && project == null
    val records = book.records
    val visible = remember(records, tab, project, book.projectPending, book.showReviewed, query) {
        if (projectIndex) emptyList() else records.filter { record ->
            val inScope = when (tab) {
                Tab.Field -> true
                Tab.Follow -> book.showReviewed == record.reviewed
                Tab.Projects -> record.projectKey == project && (!book.projectPending || !record.reviewed)
            }
            inScope && record.matches(query)
        }
    }
    val groups = remember(records, projectIndex, query) {
        if (projectIndex) records.projects(query).entries.toList() else emptyList()
    }
    Column(modifier) {
        ListHeader(book, projectIndex)
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            when {
                book.loadFailed -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("暂时无法读取本机记录")
                    TextButton(onClick = book::load) { Text("重试") }
                }
                records.isEmpty() && book.busy -> CircularProgressIndicator()
                else -> key(tab, project, query, book.showReviewed, book.projectPending) {
                    LazyColumn(
                        Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 10.dp, bottom = 28.dp),
                    ) {
                        item {
                            Column {
                                if (!book.searching) {
                                    when (tab) {
                                        Tab.Field -> CaptureActions(book)
                                        Tab.Follow -> FollowActions(book, records.count { !it.reviewed })
                                        Tab.Projects -> ProjectActions(book)
                                    }
                                } else Caption(if (projectIndex) "找到 ${groups.size} 个项目" else "找到 ${visible.size} 条记录")
                                if (tab == Tab.Follow || project != null) StatusFilter(book)
                            }
                        }
                        if (visible.isEmpty() && groups.isEmpty() && (book.searching || tab == Tab.Follow || project != null)) {
                            item {
                                Column(Modifier.padding(vertical = 30.dp)) {
                                    Caption(when {
                                        projectIndex -> "没有匹配的项目，试试其他项目名或批次。"
                                        book.searching -> "没有匹配的记录，试试其他关键词或筛选条件。"
                                        tab == Tab.Follow && book.showReviewed -> "已复核的记录会保留在这里，随时可以重新跟进。"
                                        else -> "暂无待跟进的记录。新建记录后就能在这里继续核对。"
                                    })
                                }
                            }
                        }
                        if (projectIndex) {
                            items(groups) { (name, grouped) ->
                                val pending = grouped.count { !it.reviewed }
                                ActionRow(
                                    title = name.ifEmpty { "未归档" },
                                    subtitle = "${grouped.size} 条记录  ·  $pending 条待跟进",
                                    latest = grouped.first().title,
                                    icon = if (name.isEmpty()) R.drawable.ic_field else R.drawable.ic_folder,
                                ) { if (!book.busy) book.openProject(name) }
                            }
                        } else {
                            items(visible, key = { it.id }) { record ->
                                Entry(
                                    record, wide && book.selectedId == record.id, query,
                                    pending = book.pendingOnly,
                                ) { if (!book.busy) book.selectedId = record.id }
                            }
                        }
                    }
                }
            }
        }
        if (!book.searching) Navigation(book)
    }
}

@Composable
private fun Entry(record: FieldRecord, selected: Boolean, query: String, pending: Boolean, onOpen: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val summary = remember(record, query, pending) { record.excerpt(query, pending) }
    Column(
        Modifier.fillMaxWidth().background(if (selected) colors.secondaryContainer else colors.surface)
            .clickable(role = Role.Button, onClick = onOpen).padding(vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            listOf(record.projectKey, record.status).filter { it.isNotEmpty() }.joinToString("  ·  "),
            style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis,
            color = if (record.reviewed) colors.onSurfaceVariant else colors.primary,
        )
        Text(
            record.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
            maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
        if (summary.isNotBlank()) {
            Text(
                summary, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant,
                maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
        Text(formatTime(record.updatedAt), style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
    }
    HorizontalDivider()
}
