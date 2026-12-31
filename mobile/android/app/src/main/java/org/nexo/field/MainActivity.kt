package org.nexo.field

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle
import android.widget.Toast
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    private val notebook: Notebook by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(colorScheme = if (isSystemInDarkTheme()) Night else Day) {
                Surface(Modifier.fillMaxSize()) { Workspace(notebook) }
            }
        }
    }
}

private val Day = lightColorScheme(
    primary = Color(0xFF1463BE),
    onPrimary = Color.White,
    secondary = Color(0xFF151517),
    secondaryContainer = Color(0xFFF1F2F4),
    onSecondaryContainer = Color(0xFF19191B),
    background = Color.White,
    onBackground = Color(0xFF171719),
    surface = Color.White,
    onSurface = Color(0xFF171719),
    onSurfaceVariant = Color(0xFF64656B),
    surfaceVariant = Color(0xFFF2F2F4),
    surfaceContainer = Color(0xFFF7F7F8),
    surfaceContainerHigh = Color(0xFFF7F7F8),
    outline = Color(0xFF85858C),
    outlineVariant = Color(0xFFE6E6E9),
)

private val Night = darkColorScheme(
    primary = Color(0xFF85B9FF),
    onPrimary = Color(0xFF072746),
    secondary = Color(0xFFF5F5F7),
    secondaryContainer = Color(0xFF29292C),
    onSecondaryContainer = Color(0xFFF2F2F4),
    background = Color(0xFF0C0C0D),
    onBackground = Color(0xFFF5F5F7),
    surface = Color(0xFF0C0C0D),
    onSurface = Color(0xFFF5F5F7),
    onSurfaceVariant = Color(0xFFB6B6BE),
    surfaceVariant = Color(0xFF262629),
    surfaceContainer = Color(0xFF18181A),
    surfaceContainerHigh = Color(0xFF202022),
    outline = Color(0xFF96969D),
    outlineVariant = Color(0xFF38383D),
)

// Only called by the explicit paste action. Never resolve a clipboard URI or launch an intent.
internal fun pasteFromDesktop(context: Context, notebook: Notebook) {
    val text = try {
        context.getSystemService(ClipboardManager::class.java)?.primaryClip
            ?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()
    } catch (_: SecurityException) {
        null
    }
    if (text.isNullOrBlank()) {
        notebook.message = "剪贴板没有纯文本。请先复制要跟进的内容。"
    } else {
        notebook.paste(text, replyOnly = true)
    }
}

internal fun copyRecord(context: Context, notebook: Notebook, plain: String) {
    try {
        val clipboard = checkNotNull(context.getSystemService(ClipboardManager::class.java))
        val clip = ClipData.newPlainText("PalmProf · 现场记录", plain)
        clip.description.extras = PersistableBundle().apply {
            putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
        }
        clipboard.setPrimaryClip(clip)
        if (Build.VERSION.SDK_INT < 33) notebook.message = "已复制整条记录。"
    } catch (_: RuntimeException) {
        notebook.message = "无法复制记录。请使用下方分享按钮。"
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
private fun Workspace(notebook: Notebook) {
    val context = LocalContext.current
    val selected = notebook.selected
    val imported = notebook.importText
    val editing = notebook.draft
    val suggestion = notebook.suggestion
    val message = notebook.message
    if (message != null) {
        LaunchedEffect(message) {
            Toast.makeText(context, message, Toast.LENGTH_LONG).show()
            notebook.message = null
        }
    }
    BackHandler(
        enabled = suggestion != null || editing != null || selected != null || notebook.searching || notebook.busy ||
            notebook.guide || imported != null || notebook.tab != Tab.Home || notebook.hasUnsentText,
        onBack = notebook::back,
    )
    BoxWithConstraints(
        modifier = Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing),
        contentAlignment = Alignment.TopCenter,
    ) {
        val wide = maxWidth >= 840.dp
        val page = Modifier.widthIn(max = 680.dp).fillMaxSize()
        when {
            notebook.guide -> HandoffGuide(notebook, page)
            imported != null -> TextImport(notebook, imported, page)
            suggestion != null -> SuggestionEditor(notebook, suggestion, page)
            editing != null -> Editor(notebook, editing, page)
            notebook.preview && selected != null -> SharePreview(notebook, selected, page)
            notebook.tab == Tab.Home && selected == null -> Home(notebook, page, wide)
            wide && notebook.tab != Tab.Home && notebook.records.isNotEmpty() -> Row(Modifier.widthIn(max = 1200.dp).fillMaxSize()) {
                RecordList(notebook, Modifier.width(384.dp).fillMaxHeight(), wide = true)
                VerticalDivider()
                Box(Modifier.weight(1f).fillMaxHeight(), contentAlignment = Alignment.TopCenter) {
                    if (selected != null) {
                        key(selected.id) { Detail(notebook, selected, page) }
                    } else {
                        HandoffGuide(notebook, page, inline = true)
                    }
                }
            }
            selected != null -> key(selected.id) { Detail(notebook, selected, page) }
            else -> RecordList(notebook, page, wide = false)
        }
    }
    if (notebook.confirmDiscard) {
        val leavingHome = editing == null && suggestion == null && imported == null
        AlertDialog(
            onDismissRequest = { notebook.confirmDiscard = false },
            title = { Text("放弃未保存的内容？") },
            text = if (leavingHome) {
                { Text("首页和各条记录中尚未保存的草稿都会清空，已保存的记录不受影响。") }
            } else null,
            confirmButton = {
                TextButton(onClick = notebook::discard) { Text("放弃", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { notebook.confirmDiscard = false }) { Text("继续编辑") }
            },
        )
    }
}
