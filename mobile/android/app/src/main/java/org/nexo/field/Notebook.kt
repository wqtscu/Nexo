package org.nexo.field

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class Notebook(app: Application) : AndroidViewModel(app) {
    var records by mutableStateOf(emptyList<FieldRecord>())
        private set
    var busy by mutableStateOf(false)
        private set
    var loadFailed by mutableStateOf(false)
        private set
    var message by mutableStateOf<String?>(null)
    var following by mutableStateOf(false)
        private set
    var searching by mutableStateOf(false)
    var query by mutableStateOf("")
    var selectedId by mutableStateOf<String?>(null)
    var draft by mutableStateOf<FieldRecord?>(null)
    internal var suggestion by mutableStateOf<DesktopPaste.Suggestion?>(null)
    var preview by mutableStateOf(false)
    var confirmDiscard by mutableStateOf(false)

    val selected: FieldRecord? get() = records.firstOrNull { it.id == selectedId }

    init { load() }

    fun load() {
        if (busy) return
        busy = true
        loadFailed = false
        viewModelScope.launch {
            try {
                records = withContext(Dispatchers.IO) {
                    RecordStore(getApplication()).use { it.all() }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                loadFailed = true
            } finally {
                busy = false
            }
        }
    }

    fun switchTab(pending: Boolean) {
        if (pending == following) return
        following = pending
        selectedId = null
        stopSearch()
    }

    fun stopSearch() {
        searching = false
        query = ""
    }

    fun paste(text: String) {
        if (busy || loadFailed || draft != null || suggestion != null) return
        when (val result = parseDesktopPaste(text, records)) {
            DesktopPaste.PlainText -> newRecord(text)
            is DesktopPaste.Rejected -> message = result.message
            is DesktopPaste.Suggestion -> suggestion = result
        }
    }

    fun confirmSuggestion() {
        val pending = suggestion ?: return
        if (pending.problem != null) {
            message = pending.problem
            return
        }
        save(pending.proposed)
    }

    fun discard() {
        confirmDiscard = false
        draft = null
        suggestion = null
    }

    fun newRecord(text: String = "") {
        if (busy || loadFailed) return
        selectedId = null
        val first = text.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
        val titleEnd = first.offsetByCodePoints(0, minOf(48, first.codePointCount(0, first.length)))
        draft = FieldRecord(title = first.substring(0, titleEnd), observation = text)
    }

    fun back() {
        if (busy) return
        val editing = draft
        when {
            preview -> preview = false
            suggestion != null -> confirmDiscard = true
            editing != null -> {
                if (editing == (selected ?: FieldRecord(id = editing.id))) draft = null
                else confirmDiscard = true
            }
            selectedId != null -> selectedId = null
            searching -> stopSearch()
        }
    }

    fun save(record: FieldRecord) {
        if (busy || loadFailed || record.title.isBlank()) return
        if (!record.fitsByteLimit()) {
            message = SIZE_WARNING
            return
        }
        val now = record.nextUpdate(System.currentTimeMillis())
        val new = record.createdAt == 0L
        val saved = record.copy(
            title = if (suggestion != null) record.title else record.title.trim(),
            createdAt = if (new) now else record.createdAt,
            updatedAt = now,
        )
        busy = true
        viewModelScope.launch {
            try {
                val refreshedRecords = withContext(Dispatchers.IO) {
                    RecordStore(getApplication()).use { store ->
                        if (store.save(saved, if (new) null else record.updatedAt)) null else store.all()
                    }
                }
                if (refreshedRecords != null) {
                    records = refreshedRecords
                    selectedId = record.id
                    message = "本机记录已更新，草稿未保存。请复制要保留的内容，返回查看最新记录。"
                    return@launch
                }
                records = listOf(saved) + records.filterNot { it.id == saved.id }
                draft = null
                suggestion = null
                selectedId = saved.id
                if (new) stopSearch()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                message = "未能保存。请检查设备存储空间后重试。"
            } finally {
                busy = false
            }
        }
    }
}
