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

private class TabRoute {
    var searching by mutableStateOf(false)
    var query by mutableStateOf("")
    var selectedId by mutableStateOf<String?>(null)
}

private enum class Write { Edit, Reply, Review, Swipe }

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
    private val routes = Tab.entries.associateWith { TabRoute() }
    private val route get() = routes.getValue(tab)
    private var projectName by mutableStateOf<String?>(null)
    val project: String? get() = projectName.takeIf { tab == Tab.Projects }
    var projectPending by mutableStateOf(false)
    var guide by mutableStateOf(false)
    var importText by mutableStateOf<String?>(null)
    var searching: Boolean
        get() = route.searching
        set(value) { route.searching = value }
    var query: String
        get() = route.query
        set(value) { route.query = value }
    var selectedId: String?
        get() = route.selectedId
        set(value) { route.selectedId = value }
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
    internal val pendingOnly: Boolean get() = tab == Tab.Follow || (project != null && projectPending)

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
        if (destination == tab) {
            if (project != null) openProject(null) else {
                selectedId = null
                stopSearch()
            }
        }
        tab = destination
    }

    fun openProject(name: String?) {
        projectName = name
        projectPending = false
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
        save(pending.proposed, Write.Reply)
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
        if (busy || loadFailed) return
        capture = null
        focusField = focus
        draft = record
    }

    internal fun openPreview(record: FieldRecord, request: DesktopQuestion? = null) {
        record.sizeProblem()?.let {
            message = it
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
            importText != null -> if (importText.isNullOrEmpty()) importText = null else confirmDiscard = true
            preview -> preview = false
            suggestion != null -> if (suggestion?.text.isNullOrBlank()) discard() else confirmDiscard = true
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
        if (editing.hasEdits(selected)) save(editing, Write.Edit)
    }

    internal fun toggleReview(record: FieldRecord, fromList: Boolean = false) {
        save(record.copy(reviewed = !record.reviewed), if (fromList) Write.Swipe else Write.Review)
    }

    private fun save(record: FieldRecord, action: Write) {
        if (busy || loadFailed || record.title.isBlank()) return
        record.sizeProblem()?.let {
            message = it
            return
        }
        val now = record.nextUpdate(System.currentTimeMillis())
        val new = record.createdAt == 0L
        val value = if (action == Write.Reply) record else record.forEditorSave()
        val saved = value.copy(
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
                    message = "这条记录已更新。请保留需要的内容，返回并重新打开。"
                    return@launch
                }
                records = listOf(saved) + records.filterNot { it.id == saved.id }
                draft = null
                suggestion = null
                when (action) {
                    Write.Review, Write.Swipe -> {
                        if (pendingOnly && saved.reviewed && selectedId == saved.id) selectedId = null
                    }
                    Write.Reply -> {
                        stopSearch()
                        selectedId = saved.id
                    }
                    Write.Edit -> {
                        // A new project note always goes through its final group, even from the empty tab.
                        if (tab == Tab.Projects && (new || project != saved.projectKey)) openProject(saved.projectKey)
                        if (new) stopSearch()
                        selectedId = if (new && tab == Tab.Field) null else saved.id
                    }
                }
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
