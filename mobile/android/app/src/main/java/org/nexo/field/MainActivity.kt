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
    primary = Color(0xFF146558),
    onPrimary = Color.White,
    secondary = Color(0xFF31665C),
    secondaryContainer = Color(0xFFE1EFE7),
    onSecondaryContainer = Color(0xFF144D42),
    background = Color(0xFFFBFAF5),
    onBackground = Color(0xFF1B2926),
    surface = Color(0xFFFBFAF5),
    onSurface = Color(0xFF1B2926),
    onSurfaceVariant = Color(0xFF596660),
    surfaceVariant = Color(0xFFF0F1E9),
    surfaceContainer = Color(0xFFF5F5EE),
    surfaceContainerHigh = Color.White,
    outline = Color(0xFF727E79),
    outlineVariant = Color(0xFFDEE2DA),
)

private val Night = darkColorScheme(
    primary = Color(0xFF8DD9C3),
    onPrimary = Color(0xFF103F34),
    secondary = Color(0xFF8DD9C3),
    secondaryContainer = Color(0xFF1D3931),
    onSecondaryContainer = Color(0xFFBBEFDE),
    background = Color(0xFF111916),
    onBackground = Color(0xFFE7F0EB),
    surface = Color(0xFF111916),
    onSurface = Color(0xFFE7F0EB),
    onSurfaceVariant = Color(0xFFACBDB6),
    surfaceVariant = Color(0xFF1E2B26),
    surfaceContainer = Color(0xFF18211E),
    surfaceContainerHigh = Color(0xFF20302A),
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
        notebook.paste(text)
    }
}

internal fun copyRecord(context: Context, notebook: Notebook, plain: String) {
    try {
        val clipboard = checkNotNull(context.getSystemService(ClipboardManager::class.java))
        val clip = ClipData.newPlainText("Nexo · 现场记录", plain)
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
            notebook.guide || imported != null || notebook.tab != Tab.Field,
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
            wide && notebook.records.isNotEmpty() -> Row(Modifier.widthIn(max = 1200.dp).fillMaxSize()) {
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
            selected != null -> Detail(notebook, selected, page)
            else -> RecordList(notebook, page, wide = false)
        }
    }
    if (notebook.confirmDiscard) {
        AlertDialog(
            onDismissRequest = { notebook.confirmDiscard = false },
            title = { Text("放弃未保存的内容？") },
            confirmButton = {
                TextButton(onClick = notebook::discard) { Text("放弃", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { notebook.confirmDiscard = false }) { Text("继续编辑") }
            },
        )
    }
}
