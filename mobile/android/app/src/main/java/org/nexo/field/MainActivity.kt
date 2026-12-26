package org.nexo.field

import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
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
    primary = Color(0xFF151817),
    onPrimary = Color.White,
    secondary = Color(0xFF006E60),
    secondaryContainer = Color(0xFFE7F6F1),
    background = Color.White,
    surface = Color.White,
    onSurface = Color(0xFF151817),
    onSurfaceVariant = Color(0xFF5F6865),
    surfaceVariant = Color(0xFFF3F5F4),
    outline = Color(0xFF989F9D),
    outlineVariant = Color(0xFFE4E8E6),
)

private val Night = darkColorScheme(
    primary = Color(0xFFF2F5F4),
    onPrimary = Color(0xFF101212),
    secondary = Color(0xFF62D8C3),
    secondaryContainer = Color(0xFF173A34),
    background = Color(0xFF101212),
    surface = Color(0xFF101212),
    onSurface = Color(0xFFF2F5F4),
    onSurfaceVariant = Color(0xFFABB5B0),
    surfaceVariant = Color(0xFF202423),
    outline = Color(0xFF88928F),
    outlineVariant = Color(0xFF303635),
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
        notebook.newRecord(text)
    }
}

internal fun shareText(context: Context, notebook: Notebook, record: FieldRecord) {
    if (!record.fitsByteLimit()) {
        notebook.message = SIZE_WARNING
        return
    }
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, record.asPlainText())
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
    val editing = notebook.draft
    val message = notebook.message
    if (message != null) {
        LaunchedEffect(message) {
            Toast.makeText(context, message, Toast.LENGTH_LONG).show()
            notebook.message = null
        }
    }
    BackHandler(
        enabled = editing != null || selected != null || notebook.searching || notebook.busy,
        onBack = notebook::back,
    )
    BoxWithConstraints(
        modifier = Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing),
        contentAlignment = Alignment.TopCenter,
    ) {
        val wide = maxWidth >= 840.dp
        val page = Modifier.widthIn(max = 680.dp).fillMaxSize()
        when {
            editing != null -> Editor(notebook, editing, page)
            notebook.preview && selected != null -> SharePreview(notebook, selected, page)
            wide -> Row(Modifier.widthIn(max = 1200.dp).fillMaxSize()) {
                RecordList(notebook, Modifier.width(384.dp).fillMaxHeight(), wide = true)
                VerticalDivider()
                Box(Modifier.weight(1f).fillMaxHeight(), contentAlignment = Alignment.TopCenter) {
                    if (selected != null) {
                        key(selected.id) { Detail(notebook, selected, page) }
                    } else {
                        EmptyMessage("选择一条记录", "在这里查看观察、依据和下一步。")
                    }
                }
            }
            selected != null -> Detail(notebook, selected, page)
            else -> RecordList(notebook, page, wide = false)
        }
    }
    if (notebook.confirmDiscard) {
        AlertDialog(
            onDismissRequest = { notebook.confirmDiscard = false },
            title = { Text("放弃未保存的内容？") },
            confirmButton = {
                TextButton(onClick = {
                    notebook.confirmDiscard = false
                    notebook.draft = null
                }) { Text("放弃", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { notebook.confirmDiscard = false }) { Text("继续编辑") }
            },
        )
    }
}
