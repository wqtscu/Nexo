package org.nexo.field

import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicSecureTextField
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextObfuscationMode
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun DeepSeekDialog(record: FieldRecord, onQuestion: (String) -> Unit, close: () -> Unit) {
    Dialog(
        onDismissRequest = close,
        properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn, usePlatformDefaultWidth = false),
    ) {
        val colors = MaterialTheme.colorScheme
        val view = LocalView.current
        val focus = LocalFocusManager.current
        val scope = rememberCoroutineScope()
        val preview = remember(record) { DeepSeek.preview(record) }
        val input = remember { TextFieldState() } // Deliberately excluded from state restoration.
        var busy by remember { mutableStateOf(false) }
        var issue by remember { mutableStateOf<String?>(null) }
        DisposableEffect(view) {
            val old = view.importantForAutofill
            view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            onDispose {
                input.edit { replace(0, length, "") }
                view.importantForAutofill = old
            }
        }
        Surface(
            modifier = Modifier.imePadding().padding(16.dp).widthIn(max = 520.dp).fillMaxWidth(),
            shape = RoundedCornerShape(28.dp),
        ) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("深入追问", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.SemiBold)
                    IconButton(onClick = close) { Icon(painterResource(R.drawable.ic_close), "关闭") }
                }
                when {
                    busy -> {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                        Caption("已提交给 DeepSeek，正在等待追问。")
                    }
                    else -> {
                        Caption("仅在你确认后，将下方全文交给 DeepSeek（deepseek-flash）生成一条追问。请核对分享权限和敏感信息，API 调用可能产生费用。")
                        if (preview.length > DeepSeek.LIMIT) {
                            Text("全文超过 6000 个 UTF-16 单元。请先精简记录。", color = colors.error)
                        } else {
                            Text(
                                preview, style = MaterialTheme.typography.bodyMedium,
                                modifier = Modifier.fillMaxWidth().background(colors.surfaceVariant, RoundedCornerShape(16.dp))
                                    .padding(14.dp),
                            )
                            Text("DeepSeek API Key", style = MaterialTheme.typography.titleSmall)
                            BasicSecureTextField(
                                state = input,
                                textObfuscationMode = TextObfuscationMode.Hidden,
                                textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface),
                                cursorBrush = SolidColor(colors.primary),
                                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "DeepSeek API Key" }
                                    .background(colors.surfaceVariant, RoundedCornerShape(16.dp)).padding(14.dp),
                            )
                            Caption("仅用于本次请求，关闭后清空。此应用不会保存密钥。")
                            issue?.let { Text(it, color = colors.error) }
                            PrimaryAction("发送给 DeepSeek", R.drawable.ic_send, input.text.isNotBlank() && !busy) {
                                if (busy) return@PrimaryAction
                                focus.clearFocus()
                                val key = input.text.toString().trim()
                                input.edit { replace(0, length, "") }
                                issue = null
                                busy = true
                                scope.launch {
                                    try {
                                        val result = withContext(Dispatchers.IO) { DeepSeek.ask(record, key) }
                                        onQuestion(result)
                                    } catch (error: DeepSeek.Failure) {
                                        issue = error.notice
                                    } finally {
                                        busy = false
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
