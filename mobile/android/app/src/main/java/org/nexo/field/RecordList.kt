package org.nexo.field

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

internal fun formatTime(value: Long): String = Instant.ofEpochMilli(value)
    .atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("yyyy.MM.dd  HH:mm"))

@Composable
internal fun EmptyMessage(title: String, body: String) {
    Column(
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxSize().padding(horizontal = 20.dp),
    ) {
        Icon(
            painterResource(R.drawable.ic_note), contentDescription = null,
            tint = MaterialTheme.colorScheme.secondary, modifier = Modifier.size(34.dp),
        )
        Spacer(Modifier.height(16.dp))
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(6.dp))
        Text(
            body, color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun NotebookTab(label: String, selected: Boolean, onSelect: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Column(
        Modifier.selectable(selected = selected, role = Role.Tab, onClick = onSelect)
            .heightIn(min = 52.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            label, fontSize = 24.sp, fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
            color = if (selected) colors.onSurface else colors.onSurfaceVariant,
        )
        Spacer(Modifier.height(6.dp))
        Box(Modifier.size(20.dp, 3.dp).background(if (selected) colors.secondary else Color.Transparent, CircleShape))
    }
}

@Composable
private fun ListHeader(book: Notebook) {
    Row(
        Modifier.fillMaxWidth().padding(start = 22.dp, end = 10.dp).heightIn(min = 62.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(30.dp).clip(RoundedCornerShape(8.dp)).background(Color(0xFF101938))) {
            Image(painterResource(R.drawable.nexo_foreground), null, Modifier.fillMaxSize().scale(1.25f))
        }
        Spacer(Modifier.width(10.dp))
        Text("Nexo", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        Spacer(Modifier.weight(1f))
        if (book.records.isNotEmpty()) {
            IconButton(onClick = { if (book.searching) book.stopSearch() else book.searching = true }) {
                if (book.searching) Icon(painterResource(R.drawable.ic_close), "结束查找")
                else Icon(painterResource(R.drawable.ic_search), "查找记录")
            }
        }
    }
    Row(
        Modifier.selectableGroup().padding(horizontal = 22.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(24.dp),
    ) {
        NotebookTab("现场", !book.following) { book.switchTab(false) }
        NotebookTab("跟进", book.following) { book.switchTab(true) }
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
internal fun RecordList(book: Notebook, modifier: Modifier, wide: Boolean) {
    val context = LocalContext.current
    val query = book.query.trim()
    val following = book.following
    val visible = remember(book.records, following, query) {
        book.records.filter { (!following || !it.reviewed) && it.matches(query) }
    }
    Column(modifier) {
        ListHeader(book)
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            when {
                book.loadFailed -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("暂时无法读取本机记录")
                    TextButton(onClick = book::load) { Text("重试") }
                }
                book.records.isEmpty() && book.busy -> CircularProgressIndicator()
                visible.isEmpty() && query.isNotEmpty() ->
                    EmptyMessage("没有匹配的记录", "换个关键词再试一次。")
                visible.isEmpty() && following ->
                    EmptyMessage("没有待跟进的记录", "粘贴桌面建议，确认后追加到原记录。普通文字会新建草稿。")
                visible.isEmpty() ->
                    EmptyMessage("记下第一条观察", "记录现场变化，留下调整的理由。")
                else -> key(following, query) {
                    LazyColumn(Modifier.fillMaxSize()) {
                        items(visible, key = { it.id }) { record ->
                            Entry(
                                record = record,
                                selected = wide && book.selectedId == record.id,
                                following = following,
                                onOpen = { if (!book.busy) book.selectedId = record.id },
                            )
                        }
                    }
                }
            }
        }
        if (!book.loadFailed) {
            Button(
                onClick = {
                    if (following) pasteFromDesktop(context, book)
                    else book.newRecord()
                },
                enabled = !book.busy,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp)
                    .heightIn(min = 54.dp),
            ) {
                Icon(painterResource(if (following) R.drawable.ic_paste else R.drawable.ic_add), null)
                Spacer(Modifier.width(8.dp))
                Text(if (following) "粘贴桌面建议或文字" else "新建记录", fontSize = 16.sp)
            }
        }
    }
}

@Composable
private fun Entry(record: FieldRecord, selected: Boolean, following: Boolean, onOpen: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val summary = if (following) record.next.ifBlank { record.observation } else record.observation.ifBlank { record.next }
    Column(
        Modifier.fillMaxWidth().background(if (selected) colors.secondaryContainer else colors.surface)
            .clickable(onClick = onOpen).padding(horizontal = 22.dp),
    ) {
        Spacer(Modifier.height(16.dp))
        if (record.project.isNotBlank()) {
            Text(
                record.project, style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(4.dp))
        }
        Text(
            record.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
            maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
        if (summary.isNotBlank()) {
            Spacer(Modifier.height(5.dp))
            Text(
                summary, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant,
                maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                record.status, style = MaterialTheme.typography.labelMedium,
                color = if (record.reviewed) colors.onSurfaceVariant else colors.secondary,
            )
            Spacer(Modifier.weight(1f))
            Text(formatTime(record.updatedAt), style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
        }
        Spacer(Modifier.height(16.dp))
        HorizontalDivider()
    }
}
