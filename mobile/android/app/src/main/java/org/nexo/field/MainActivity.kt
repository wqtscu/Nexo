package org.nexo.field

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    private val notebook: Notebook by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        setContent { Workspace(notebook) }
    }

    override fun onPause() {
        if (Build.VERSION.SDK_INT < 33) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        if (Build.VERSION.SDK_INT < 33) window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (notebook.loadFailed) notebook.load()
    }
}

// Overview can show a live, still-resumed activity. Keep the journal visible while
// its own menus or dialogs have focus, and cover every surface when focus leaves.
private val LocalJournalWindows = staticCompositionLocalOf<MutableList<WindowInfo>> { error("Missing journal window group") }

internal fun Modifier.protectPreview(): Modifier = composed {
    val windows = LocalJournalWindows.current
    val info = LocalWindowInfo.current
    val cover = MaterialTheme.colorScheme.background
    DisposableEffect(windows, info) {
        windows.add(info)
        onDispose { windows.remove(info) }
    }
    drawWithContent {
        if (windows.any { it.isWindowFocused }) drawContent() else drawRect(cover)
    }
}

private val Day = lightColorScheme(
    primary = Color(0xFF04635C),
    onPrimary = Color.White,
    secondary = Color(0xFF04635C),
    secondaryContainer = Color(0xFFE9EFEB),
    onSecondaryContainer = Color(0xFF144D42),
    background = Color(0xFFFAFAF6),
    onBackground = Color(0xFF142929),
    surface = Color(0xFFFAFAF6),
    onSurface = Color(0xFF142929),
    onSurfaceVariant = Color(0xFF596660),
    surfaceVariant = Color(0xFFF0F1E9),
    surfaceContainer = Color(0xFFF5F5EE),
    surfaceContainerHigh = Color.White,
    outline = Color(0xFF727E79),
    outlineVariant = Color(0xFFDEE2DA),
)

private val Night = darkColorScheme(
    primary = Color(0xFF70D6C2),
    onPrimary = Color(0xFF103F34),
    secondary = Color(0xFF70D6C2),
    secondaryContainer = Color(0xFF192826),
    onSecondaryContainer = Color(0xFFBBEFDE),
    background = Color(0xFF0E1414),
    onBackground = Color(0xFFEBF2ED),
    surface = Color(0xFF0E1414),
    onSurface = Color(0xFFEBF2ED),
    onSurfaceVariant = Color(0xFFACBDB6),
    surfaceVariant = Color(0xFF1E2B26),
    surfaceContainer = Color(0xFF18211E),
    surfaceContainerHigh = Color(0xFF20302A),
    outline = Color(0xFF88928F),
    outlineVariant = Color(0xFF303635),
)

// Never resolve clipboard URIs or launch attached intents.
internal fun ClipData.plainItems() =
    (0 until itemCount).mapNotNull { getItemAt(it).text?.toString() }.joinToString("\n")

// Both entry points read only plain text, and only after an explicit tap.
internal fun pasteFromDesktop(context: Context, notebook: Notebook, appendToImport: Boolean = false) {
    val text = try {
        context.getSystemService(ClipboardManager::class.java)?.primaryClip?.plainItems()
    } catch (_: RuntimeException) {
        null
    }
    if (text.isNullOrBlank()) {
        notebook.message = "剪贴板中没有可用文字。"
    } else if (appendToImport) {
        val previous = notebook.importText ?: return
        notebook.importText = if (previous.isEmpty()) text else previous + "\n" + text
    } else {
        notebook.paste(text)
    }
}

internal fun copyRecord(context: Context, notebook: Notebook, plain: String): Boolean {
    return try {
        val clipboard = checkNotNull(context.getSystemService(ClipboardManager::class.java))
        val clip = ClipData.newPlainText("Nexo · 现场记录", plain)
        clip.description.extras = PersistableBundle().apply {
            // ClipDescription.EXTRA_IS_SENSITIVE is only declared from API 33.
            putBoolean("android.content.extra.IS_SENSITIVE", true)
        }
        clipboard.setPrimaryClip(clip)
        true
    } catch (_: RuntimeException) {
        notebook.message = "无法复制记录。请使用下方分享按钮。"
        false
    }
}

internal fun shareText(context: Context, notebook: Notebook, plain: String) {
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, plain)
    }
    try {
        context.startActivity(Intent.createChooser(send, "分享现场记录"))
    } catch (_: RuntimeException) {
        notebook.message = "无法打开分享菜单，可长按预览选择并复制文本。"
    }
}

@Composable
internal fun Workspace(notebook: Notebook) {
    val windows = remember { mutableStateListOf<WindowInfo>() }
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) Night else Day) {
        CompositionLocalProvider(LocalJournalWindows provides windows) {
            Surface(Modifier.fillMaxSize().protectPreview()) { JournalContent(notebook) }
        }
    }
}

@Composable
private fun JournalContent(notebook: Notebook) {
    val selected = notebook.selected
    val imported = notebook.importText
    val editing = notebook.draft
    val suggestion = notebook.suggestion
    val message = notebook.message
    BackHandler(
        enabled = suggestion != null || editing != null || selected != null || notebook.searching || notebook.busy ||
            notebook.guide || imported != null || notebook.tab != Tab.Field,
        onBack = notebook::back,
    )
    BoxWithConstraints(
        modifier = Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing),
        contentAlignment = Alignment.TopCenter,
    ) {
        val wide = maxWidth >= 840.dp
        val page = Modifier.widthIn(max = 664.dp).fillMaxSize()
        when {
            notebook.guide -> HandoffGuide(notebook, page)
            imported != null -> TextImport(notebook, imported, page)
            suggestion != null -> SuggestionEditor(notebook, suggestion, page)
            editing != null -> Editor(notebook, editing, page)
            notebook.preview && selected != null -> SharePreview(notebook, selected, page)
            else -> Column(Modifier.widthIn(max = 1200.dp).fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                if (wide) Navigation(notebook, wide = true)
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                    if (wide && notebook.records.isNotEmpty() && !notebook.loadFailed) {
                        Row(Modifier.fillMaxSize()) {
                            RecordList(notebook, Modifier.width(384.dp).fillMaxHeight(), wide = true)
                            VerticalDivider()
                            Box(Modifier.weight(1f).fillMaxHeight(), contentAlignment = Alignment.TopCenter) {
                                if (selected == null) HandoffGuide(notebook, page, inline = true)
                                else key(selected.id, notebook.tab) { Detail(notebook, selected, page) }
                            }
                        }
                    } else if (selected != null && !notebook.loadFailed) {
                        key(selected.id, notebook.tab) { Detail(notebook, selected, page) }
                    } else {
                        RecordList(notebook, page, wide = false)
                    }
                }
                if (!wide) Navigation(notebook, wide = false)
            }
        }
    }
    if (message != null) {
        AlertDialog(
            modifier = Modifier.protectPreview(),
            onDismissRequest = { notebook.message = null },
            title = { Text("未完成") },
            text = { Text(message) },
            confirmButton = { TextButton(onClick = { notebook.message = null }) { Text("好") } },
        )
    } else if (notebook.confirmDiscard) {
        AlertDialog(
            modifier = Modifier.protectPreview(),
            onDismissRequest = { notebook.confirmDiscard = false },
            title = { Text(if (imported == null) "放弃未保存的修改？" else "放弃导入的文字？") },
            confirmButton = {
                TextButton(onClick = notebook::discard) {
                    Text(if (imported == null) "放弃修改" else "放弃导入", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { notebook.confirmDiscard = false }) {
                    Text(if (imported == null) "继续编辑" else "继续核对")
                }
            },
        )
    }
}
