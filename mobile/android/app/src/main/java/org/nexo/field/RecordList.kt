package org.nexo.field

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

internal fun formatTime(value: Long): String = Instant.ofEpochMilli(value)
    .atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("yyyy.MM.dd  HH:mm"))

@Composable
private fun ListHeader(book: Notebook) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 6.dp).heightIn(min = 56.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = book::back, enabled = !book.busy) {
            Icon(painterResource(R.drawable.ic_back), "返回")
        }
        Text(book.tab.label, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.weight(1f))
        if (book.records.isNotEmpty()) {
            IconButton(onClick = { if (book.searching) book.stopSearch() else book.searching = true }) {
                if (book.searching) Icon(painterResource(R.drawable.ic_close), "结束查找")
                else Icon(painterResource(R.drawable.ic_search), "查找记录")
            }
        }
        IconButton(enabled = !book.busy && !book.loadFailed, onClick = { book.newRecord() }) {
            Icon(painterResource(R.drawable.ic_compose), "新建记录")
        }
    }
    if (book.searching) {
        val focus = remember { FocusRequester() }
        OutlinedTextField(
            value = book.query, onValueChange = { book.query = it },
            placeholder = { Text("查找标题、批次或内容") },
            singleLine = true, shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)
                .focusRequester(focus),
        )
        LaunchedEffect(Unit) { focus.requestFocus() }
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
        onClick = action, enabled = enabled, shape = RoundedCornerShape(28.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.onSurface, contentColor = MaterialTheme.colorScheme.surface,
        ),
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
    ) {
        Icon(painterResource(icon), null, Modifier.size(21.dp))
        Spacer(Modifier.width(8.dp))
        Text(label, style = MaterialTheme.typography.titleMedium)
    }
}

@Composable
private fun ActionRow(title: String, subtitle: String, icon: Int, onOpen: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen).padding(vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(icon), null, Modifier.size(28.dp), tint = colors.onSurfaceVariant)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(3.dp))
            Caption(subtitle)
        }
        Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(18.dp), tint = colors.outline)
    }
    HorizontalDivider(Modifier.padding(start = 42.dp))
}

@Composable
private fun FollowActions(book: Notebook, count: Int) {
    val context = LocalContext.current
    ActionRow("粘贴桌面回复", "核对后追加到原记录的「下一步」", R.drawable.ic_paste) {
        if (!book.busy) pasteFromDesktop(context, book)
    }
    Spacer(Modifier.height(16.dp))
    Caption("还有 $count 条待跟进")
}

@Composable
private fun ProjectActions(book: Notebook) {
    val project = book.project
    if (project != null) Headline(project.ifEmpty { "未归档" })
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
private fun ProjectFilter(book: Notebook) {
    fun choose(value: Boolean) {
        book.projectPending = value
        book.selectedId = null
    }
    Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        FilterChip(!book.projectPending, { choose(false) }, { Text("全部") }, enabled = !book.busy)
        FilterChip(book.projectPending, { choose(true) }, { Text("待跟进") }, enabled = !book.busy)
    }
}

@Composable
internal fun RecordList(book: Notebook, modifier: Modifier, wide: Boolean) {
    val query = book.query.trim()
    val tab = book.tab
    val project = book.project
    val projectIndex = tab == Tab.Projects && project == null
    val records = book.records
    val visible = remember(records, tab, project, book.projectPending, query) {
        records.filter { record ->
            val inScope = when (tab) {
                Tab.Home, Tab.Field -> true
                Tab.Follow -> !record.reviewed
                Tab.Projects -> project == null || (record.projectKey == project && (!book.projectPending || !record.reviewed))
            }
            inScope && record.matches(query)
        }
    }
    val groups = remember(visible, projectIndex) {
        if (projectIndex) visible.projects().entries.toList() else emptyList()
    }
    Column(modifier) {
        ListHeader(book)
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            when {
                book.loadFailed -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("暂时无法读取本机记录")
                    TextButton(onClick = book::load) { Text("重试") }
                }
                records.isEmpty() && book.busy -> CircularProgressIndicator()
                else -> key(tab, project, query, book.projectPending) {
                    LazyColumn(
                        Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 10.dp, bottom = 28.dp),
                    ) {
                        item {
                            Column {
                                if (!book.searching) {
                                    when (tab) {
                                        Tab.Home, Tab.Field -> Caption(if (records.isEmpty()) "还没有记录。点右上角新建，或回到首页写下一个问题。" else "共 ${records.size} 条记录")
                                        Tab.Follow -> FollowActions(book, records.count { !it.reviewed })
                                        Tab.Projects -> ProjectActions(book)
                                    }
                                } else Caption("找到 ${visible.size} 条记录")
                                if (project != null) ProjectFilter(book)
                            }
                        }
                        if (visible.isEmpty() && (book.searching || tab == Tab.Follow || project != null)) {
                            item {
                                Column(Modifier.padding(vertical = 30.dp)) {
                                    Caption(when {
                                        book.searching -> "没有匹配的记录，试试其他关键词或筛选条件。"
                                        tab == Tab.Follow -> "暂无待跟进事项。已复核的记录可以在「全部记录」中搜索。"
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
                                    subtitle = if (query.isEmpty()) "${grouped.size} 条记录  ·  $pending 条待跟进"
                                        else "匹配 ${grouped.size} 条  ·  打开全部记录",
                                    icon = if (name.isEmpty()) R.drawable.ic_field else R.drawable.ic_folder,
                                ) { if (!book.busy) book.openProject(name) }
                            }
                        } else {
                            items(visible, key = { it.id }) { record ->
                                Entry(
                                    record, wide && book.selectedId == record.id, query,
                                    pending = tab == Tab.Follow || book.projectPending,
                                ) { book.openRecord(record) }
                            }
                        }
                    }
                }
            }
        }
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
