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

internal enum class Tab(val label: String) { Field("现场"), Follow("跟进"), Projects("项目") }

class Notebook internal constructor(app: Application, private val databaseName: String) : AndroidViewModel(app) {
    constructor(app: Application) : this(app, "field.db")

    var records by mutableStateOf(emptyList<FieldRecord>())
        private set
    var busy by mutableStateOf(false)
        private set
    var loadFailed by mutableStateOf(false)
        private set
    var message by mutableStateOf<String?>(null)
    internal var tab by mutableStateOf(Tab.Field)
        private set
    var project by mutableStateOf<String?>(null)
        private set
    var projectPending by mutableStateOf(false)
    var showReviewed by mutableStateOf(false)
    var guide by mutableStateOf(false)
    var importText by mutableStateOf<String?>(null)
    var searching by mutableStateOf(false)
    var query by mutableStateOf("")
    var selectedId by mutableStateOf<String?>(null)
    var draft by mutableStateOf<FieldRecord?>(null)
    internal var capture by mutableStateOf<Capture?>(null)
        private set
    internal var focusField by mutableStateOf<MissingField?>(null)
        private set
    internal var suggestion by mutableStateOf<DesktopPaste.Suggestion?>(null)
    var preview by mutableStateOf(false)
        private set
    internal var question by mutableStateOf<DesktopQuestion?>(null)
    var confirmDiscard by mutableStateOf(false)

    val selected: FieldRecord? get() = records.firstOrNull { it.id == selectedId }
    internal val pendingOnly: Boolean get() = (tab == Tab.Follow && !showReviewed) || projectPending

    internal fun chooseTemplate(template: Capture?) {
        if (draft != null && !busy) capture = template
    }

    init { load() }

    fun load() {
        if (busy) return
        busy = true
        loadFailed = false
        viewModelScope.launch {
            try {
                records = withContext(Dispatchers.IO) {
                    RecordStore(getApplication(), databaseName).use { it.all() }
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

    internal fun switchTab(destination: Tab) {
        if (busy) return
        tab = destination
        showReviewed = false
        openProject(null)
    }

    fun openProject(name: String?) {
        project = name
        projectPending = false
        selectedId = null
        stopSearch()
    }

    fun stopSearch() {
        searching = false
        query = ""
    }

    fun paste(text: String) {
        if (busy || loadFailed || text.isBlank() || draft != null || suggestion != null) return
        when (val result = parseDesktopPaste(text, records)) {
            DesktopPaste.PlainText -> newRecord(text)
            is DesktopPaste.Rejected -> {
                message = result.message
                return
            }
            is DesktopPaste.Suggestion -> suggestion = result
        }
        importText = null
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
        importText = null
        draft = null
        suggestion = null
    }

    internal fun newRecord(text: String = "", template: Capture? = null) {
        if (busy || loadFailed) return
        guide = false
        selectedId = null
        capture = template
        focusField = null
        draft = createDraft(text, project.orEmpty())
    }

    internal fun edit(record: FieldRecord, focus: MissingField? = null) {
        capture = null
        focusField = focus
        draft = record
    }

    internal fun openPreview(record: FieldRecord, request: DesktopQuestion? = null) {
        if (!record.fitsByteLimit()) {
            message = SIZE_WARNING
            return
        }
        question = request
        preview = true
    }

    fun back() {
        if (busy) return
        val editing = draft
        when {
            guide -> guide = false
            importText != null -> if (importText.isNullOrBlank()) importText = null else confirmDiscard = true
            preview -> preview = false
            suggestion != null -> confirmDiscard = true
            editing != null -> {
                if (!editing.hasEdits(selected ?: FieldRecord(id = editing.id, project = project.orEmpty()))) draft = null
                else confirmDiscard = true
            }
            selectedId != null -> selectedId = null
            searching -> stopSearch()
            project != null -> openProject(null)
            tab != Tab.Field -> switchTab(Tab.Field)
        }
    }

    fun saveDraft() {
        val editing = draft ?: return
        if (editing.hasEdits(selected)) save(editing.forEditorSave())
    }

    internal fun toggleReview(record: FieldRecord) {
        save(record.copy(reviewed = !record.reviewed), closeDetail = tab == Tab.Follow || projectPending)
    }

    private fun save(record: FieldRecord, closeDetail: Boolean = false) {
        if (busy || loadFailed || record.title.isBlank()) return
        if (!record.fitsByteLimit()) {
            message = SIZE_WARNING
            return
        }
        val now = record.nextUpdate(System.currentTimeMillis())
        val new = record.createdAt == 0L
        val saved = record.copy(
            createdAt = if (new) now else record.createdAt,
            updatedAt = now,
        )
        busy = true
        viewModelScope.launch {
            try {
                val refreshedRecords = withContext(Dispatchers.IO) {
                    RecordStore(getApplication(), databaseName).use { store ->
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
                if (project != null && project != saved.projectKey) openProject(saved.projectKey)
                if (tab == Tab.Follow && (new || suggestion != null)) {
                    showReviewed = saved.reviewed
                    stopSearch()
                }
                if (suggestion != null) message = "已追加到原记录的「下一步」。"
                draft = null
                suggestion = null
                selectedId = if (closeDetail) null else saved.id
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
