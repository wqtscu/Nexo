package org.nexo.field

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

@Composable
internal fun Home(book: Notebook, page: Modifier, wide: Boolean) {
    if (wide) {
        Row(Modifier.widthIn(max = 1200.dp).fillMaxSize()) {
            Sidebar(book, Modifier.width(310.dp).fillMaxHeight(), null)
            VerticalDivider()
            Box(Modifier.weight(1f), contentAlignment = Alignment.TopCenter) {
                StartQuestion(book, page, openDrawer = null)
            }
        }
    } else {
        val drawer = rememberDrawerState(DrawerValue.Closed)
        val scope = rememberCoroutineScope()
        val focus = LocalFocusManager.current
        fun close() { scope.launch { drawer.close() } }
        LaunchedEffect(drawer.currentValue) {
            if (drawer.isClosed) focus.clearFocus()
        }
        ModalNavigationDrawer(
            drawerState = drawer,
            drawerContent = {
                ModalDrawerSheet(
                    drawerContainerColor = MaterialTheme.colorScheme.surface,
                    windowInsets = WindowInsets(0, 0, 0, 0),
                    modifier = Modifier.fillMaxWidth(0.88f),
                ) {
                    Sidebar(book, Modifier.fillMaxSize(), ::close)
                }
            },
        ) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
                StartQuestion(book, page) {
                    focus.clearFocus()
                    scope.launch { drawer.open() }
                }
            }
        }
        BackHandler(enabled = drawer.isOpen, onBack = ::close)
    }
}

@Composable
private fun Sidebar(book: Notebook, modifier: Modifier, close: (() -> Unit)?) {
    var query by remember { mutableStateOf("") }
    val results = remember(query, book.records) {
        if (query.isBlank()) book.records.take(10) else book.records.filter { it.matches(query.trim()) }
    }
    Column(modifier.padding(20.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("PalmProf", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            if (close != null) IconButton(onClick = close) { Icon(painterResource(R.drawable.ic_close), "关闭菜单") }
        }
        if (!book.loadFailed) {
            OutlinedTextField(
                value = query, onValueChange = { query = it }, singleLine = true,
                placeholder = { Text("搜索记录") }, leadingIcon = { Icon(painterResource(R.drawable.ic_search), null) },
                modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp).semantics { contentDescription = "搜索记录" },
                shape = RoundedCornerShape(28.dp),
                colors = OutlinedTextFieldDefaults.colors(unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant),
            )
        }
        LazyColumn(Modifier.fillMaxWidth().weight(1f)) {
            if (query.isBlank()) {
                item {
                    if (!book.loadFailed) {
                        MenuRow("新建记录", R.drawable.ic_compose, !book.busy) { close?.invoke(); book.newRecord() }
                        MenuRow(Tab.Field.label, R.drawable.ic_field, !book.busy) { close?.invoke(); book.switchTab(Tab.Field) }
                        MenuRow(Tab.Follow.label, R.drawable.ic_note, !book.busy) { close?.invoke(); book.switchTab(Tab.Follow) }
                        MenuRow(Tab.Projects.label, R.drawable.ic_folder, !book.busy) { close?.invoke(); book.switchTab(Tab.Projects) }
                    }
                    MenuRow("交接示例", R.drawable.ic_help, !book.busy) { close?.invoke(); book.guide = true }
                }
            }
            if (results.isNotEmpty()) {
                item {
                    HorizontalDivider(Modifier.padding(vertical = 16.dp))
                    Caption(if (query.isBlank()) "最近" else "搜索结果")
                    Spacer(Modifier.height(8.dp))
                }
                items(results, key = { it.id }) { record ->
                    Text(
                        record.title, maxLines = 2, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.fillMaxWidth().clickable(enabled = !book.busy, role = Role.Button) {
                            close?.invoke()
                            book.openRecord(record)
                        }.padding(vertical = 14.dp),
                    )
                }
            } else if (query.isNotBlank()) item { Caption("没有匹配的记录。") }
        }
    }
}

@Composable
private fun StartQuestion(book: Notebook, modifier: Modifier, openDrawer: (() -> Unit)?) {
    val colors = MaterialTheme.colorScheme
    val enabled = !book.busy && !book.loadFailed
    var actions by remember { mutableStateOf(false) }
    var typing by remember { mutableStateOf(false) }
    Column(modifier) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp).heightIn(min = 56.dp),
            verticalAlignment = Alignment.CenterVertically) {
            if (openDrawer != null) {
                IconButton(onClick = openDrawer, enabled = !book.busy) {
                    Icon(painterResource(R.drawable.ic_menu), "历史与项目")
                }
            } else Spacer(Modifier.width(48.dp))
            Text("PalmProf", Modifier.weight(1f), textAlign = TextAlign.Center,
                style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            IconButton(onClick = { book.newRecord() }, enabled = enabled) {
                Icon(painterResource(R.drawable.ic_compose), "新建记录")
            }
        }
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
        ) {
            Image(
                painterResource(R.drawable.nexo_reader), contentDescription = null,
                modifier = Modifier.size(86.dp).then(
                    if (isSystemInDarkTheme()) Modifier.background(Color.White, CircleShape)
                    else Modifier,
                ),
            )
            Spacer(Modifier.height(8.dp))
            Text(
                "今天想弄清什么？", style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.SemiBold, letterSpacing = (-0.5).sp, textAlign = TextAlign.Center,
                modifier = Modifier.semantics { heading() },
            )
            Spacer(Modifier.height(30.dp))
            val pending = remember(book.records) { book.records.recentPending() }
            when {
                book.loadFailed -> {
                    Caption("暂时无法读取本机记录")
                    TextButton(onClick = book::load) { Text("重试") }
                }
                book.busy && book.records.isEmpty() -> CircularProgressIndicator()
                pending.isEmpty() -> Column {
                    listOf(
                        "记录实验观察" to Capture.Observation,
                        "排查异常" to Capture.Incident,
                        "留下组会猜想" to Capture.Meeting,
                    ).forEach { (label, capture) ->
                        Row(
                            Modifier.clickable(enabled = enabled, role = Role.Button) { book.newRecord(template = capture) }
                                .heightIn(min = 48.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Icon(painterResource(capture.icon), null, tint = colors.onSurfaceVariant)
                            Text(label, color = colors.onSurface.copy(alpha = 0.75f))
                        }
                    }
                }
                else -> Column(Modifier.widthIn(max = 460.dp).fillMaxWidth()) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("接着上次", Modifier.weight(1f), style = MaterialTheme.typography.titleSmall,
                            color = colors.onSurfaceVariant)
                        TextButton(enabled = enabled, onClick = { book.switchTab(Tab.Follow) }) { Text("查看全部") }
                    }
                    pending.forEach { record ->
                        val subtitle = remember(record) {
                            record.excerpt("", pending = true).ifBlank { record.missingField?.prompt ?: "继续跟进" }
                        }
                        Row(
                            Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button) { book.openRecord(record) }
                                .padding(vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                        ) {
                            Icon(painterResource(R.drawable.ic_note), null, tint = colors.onSurfaceVariant)
                            Column(Modifier.weight(1f)) {
                                Text(record.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(subtitle, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant,
                                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(16.dp), tint = colors.outline)
                        }
                    }
                }
            }
        }
        Composer(book.thought, "记下观察或问题", "更多选项", "保存到本机", enabled,
            onChange = { book.thought = it }, onOptions = { actions = true }, onSend = book::send,
            onFocus = { typing = it })
        if (!typing) {
            Row(Modifier.align(Alignment.CenterHorizontally).padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Icon(painterResource(R.drawable.ic_lock), null, Modifier.size(14.dp), tint = colors.onSurfaceVariant)
                Text("仅保存在本机", style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
            }
        }
    }
    if (actions) CaptureSheet(book) { actions = false }
}

private val Capture.icon: Int get() = when (this) {
    Capture.Observation -> R.drawable.ic_experiment
    Capture.Incident -> R.drawable.ic_incident
    Capture.Meeting -> R.drawable.ic_meeting
    Capture.Conference -> R.drawable.ic_conference
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CaptureSheet(book: Notebook, close: () -> Unit) {
    val context = LocalContext.current
    ModalBottomSheet(
        onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 20.dp)) {
            Capture.entries.forEach { capture ->
                MenuRow(capture.title, capture.icon) { close(); book.newRecord(template = capture) }
            }
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            MenuRow("导入文字", R.drawable.ic_paste) { close(); book.importText = "" }
            MenuRow("粘贴桌面回复", R.drawable.ic_desktop) { close(); pasteFromDesktop(context, book) }
            MenuRow("项目", R.drawable.ic_folder) { close(); book.switchTab(Tab.Projects) }
            MenuRow("交接示例", R.drawable.ic_help) { close(); book.guide = true }
        }
    }
}

@Composable
private fun MenuRow(
    title: String, icon: Int, enabled: Boolean = true, onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .heightIn(min = 54.dp).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(icon), null, Modifier.size(22.dp), tint = colors.onSurfaceVariant)
        Text(
            title, modifier = Modifier.weight(1f).padding(horizontal = 14.dp),
            style = MaterialTheme.typography.bodyLarge, color = if (enabled) colors.onSurface else colors.outline,
            maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
internal fun Composer(
    value: String, hint: String, options: String, send: String, enabled: Boolean,
    onChange: (String) -> Unit, onOptions: () -> Unit, onSend: () -> Unit, onFocus: (Boolean) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val ready = enabled && value.isNotBlank()
    val configuration = LocalConfiguration.current
    val focus = LocalFocusManager.current
    Surface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
        color = if (isSystemInDarkTheme()) colors.surfaceContainerHigh else colors.surface,
        shadowElevation = 4.dp, shape = RoundedCornerShape(29.dp),
        border = BorderStroke(0.7.dp, colors.outlineVariant),
    ) {
        Row(Modifier.padding(4.dp), verticalAlignment = Alignment.Bottom) {
            IconButton(enabled = enabled, onClick = { focus.clearFocus(); onOptions() }) {
                Icon(painterResource(R.drawable.ic_add), options, Modifier.size(26.dp))
            }
            BasicTextField(
                value = value, onValueChange = onChange, enabled = enabled,
                maxLines = if (configuration.screenHeightDp < 480 || configuration.fontScale > 1.4f) 2 else 5,
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface),
                cursorBrush = SolidColor(colors.primary),
                modifier = Modifier.weight(1f).onFocusChanged { onFocus(it.isFocused) }.semantics { contentDescription = hint },
                decorationBox = { input ->
                    Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(vertical = 12.dp),
                        contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) Text(hint, color = colors.onSurfaceVariant)
                        input()
                    }
                },
            )
            IconButton(onClick = onSend, enabled = ready) {
                Box(
                    Modifier.size(36.dp).background(if (ready) colors.onSurface else colors.outline, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.ic_send), send, Modifier.size(21.dp), tint = colors.surface)
                }
            }
        }
    }
}
