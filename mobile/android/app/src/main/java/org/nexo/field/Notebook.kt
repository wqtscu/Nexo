package org.nexo.field

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class Tab(val label: String) {
    Home("新问题"), Field("全部记录"), Follow("待跟进"), Projects("项目")
}

class Notebook(app: Application) : AndroidViewModel(app) {
    var records by mutableStateOf(emptyList<FieldRecord>())
        private set
    var busy by mutableStateOf(false)
        private set
    var loadFailed by mutableStateOf(false)
        private set
    var message by mutableStateOf<String?>(null)
    internal var tab by mutableStateOf(Tab.Home)
        private set
    var project by mutableStateOf<String?>(null)
        private set
    var projectPending by mutableStateOf(false)
    var guide by mutableStateOf(false)
    var importText by mutableStateOf<String?>(null)
    var searching by mutableStateOf(false)
    var query by mutableStateOf("")
    var selectedId by mutableStateOf<String?>(null)
    var draft by mutableStateOf<FieldRecord?>(null)
    internal var capture by mutableStateOf<Capture?>(null)
    internal var suggestion by mutableStateOf<DesktopPaste.Suggestion?>(null)
    var preview by mutableStateOf(false)
        private set
    internal var question by mutableStateOf<DesktopQuestion?>(null)
    var confirmDiscard by mutableStateOf(false)

    // Keep private, unfinished text in memory across rotation, menus and record switches.
    var thought by mutableStateOf("")
    private val answers = mutableStateMapOf<String, Answer>()
    private var composerSuggestion = false
    private val trail = ArrayDeque<String>()
    private var pendingRoot: String? = null

    val hasUnsentText: Boolean get() = thought.isNotBlank() || answers.values.any { it.text.isNotBlank() }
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

    internal fun switchTab(destination: Tab) {
        if (busy) return
        tab = destination
        openProject(null)
    }

    fun openRecord(record: FieldRecord, related: Boolean = false) {
        if (busy) return
        if (related) {
            selectedId?.let { trail.addLast(it) }
        } else {
            trail.clear()
            pendingRoot = record.id.takeIf { tab == Tab.Follow || projectPending }
        }
        selectedId = record.id
    }

    fun openProject(name: String?) {
        trail.clear()
        project = name
        projectPending = false
        selectedId = null
        stopSearch()
    }

    fun stopSearch() {
        searching = false
        query = ""
    }

    internal fun answer(record: FieldRecord): Answer = answers[record.id]?.forRecord(record) ?: Answer(record.followUpField)

    internal fun updateAnswer(record: FieldRecord, answer: Answer) {
        if (!busy) answers[record.id] = answer
    }

    fun send() {
        if (busy || loadFailed || suggestion != null) return
        val record = selected
        val answer = record?.let { answer(it) }
        val text = answer?.text ?: thought
        if (text.isBlank()) return
        if (record != null && answer != null && answer.projectConflict(record)) {
            message = "已有项目，请点「＋」重新选择补充内容。"
            return
        }
        // An envelope typed or pasted here must go through the same manual review as the + menu.
        when (val result = parseDesktopPaste(text, records)) {
            is DesktopPaste.Rejected -> message = result.message
            is DesktopPaste.Suggestion -> {
                if (record != null && record.id != result.original.id) {
                    message = "这条建议属于另一条记录。请打开原记录或在首页粘贴。"
                    return
                }
                composerSuggestion = true
                suggestion = result
            }
            DesktopPaste.PlainText -> {
                val updated = if (record == null) createDraft(text, "") else {
                    record.appendAnswer(checkNotNull(answer).field, text) ?: run {
                        message = "请填写单行项目名称。已有项目可在编辑中修改。"
                        return
                    }
                }
                save(updated, fromComposer = true)
            }
        }
    }

    // Only the editor's explicit save action persists a capture. An adapter may never
    // displace a draft or foreground another screen while the user is working.
    internal fun previewCapture(text: String, source: CaptureSource): Boolean {
        if (busy || loadFailed || draft != null || suggestion != null || preview || guide || confirmDiscard) return false
        if (source is CaptureSource.Device &&
            (tab != Tab.Home || selectedId != null || importText != null || thought.isNotEmpty())) return false
        val prepared = prepareCapture(text, source) ?: return false
        trail.clear()
        selectedId = null
        capture = null
        draft = prepared.copy(project = project.orEmpty())
        return true
    }

    fun paste(text: String, replyOnly: Boolean = false) {
        if (busy || loadFailed || text.isBlank() || draft != null || suggestion != null) return
        when (val result = parseDesktopPaste(text, records)) {
            DesktopPaste.PlainText -> if (replyOnly || !previewCapture(text, CaptureSource.Manual)) {
                message = if (replyOnly) "请从桌面复制完整建议。普通文字可用「导入文字」。" else "请检查原文后重试。"
                return
            }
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
        save(pending.proposed, fromComposer = composerSuggestion)
    }

    fun discard() {
        confirmDiscard = false
        if (draft == null && suggestion == null && importText == null) {
            thought = ""
            answers.clear()
        }
        composerSuggestion = false
        importText = null
        draft = null
        suggestion = null
    }

    internal fun newRecord(template: Capture? = null) {
        if (busy || loadFailed) return
        guide = false
        trail.clear()
        selectedId = null
        capture = template
        draft = FieldRecord(project = project.orEmpty())
    }

    internal fun edit(record: FieldRecord) {
        capture = null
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
                if (editing == (selected ?: FieldRecord(id = editing.id, project = project.orEmpty()))) draft = null
                else confirmDiscard = true
            }
            selectedId != null -> selectedId = trail.removeLastOrNull()
            searching -> stopSearch()
            project != null -> openProject(null)
            tab != Tab.Home -> switchTab(Tab.Home)
            hasUnsentText -> confirmDiscard = true
        }
    }

    fun save(record: FieldRecord, fromComposer: Boolean = false) {
        if (busy || loadFailed || !record.canSaveOver(selected)) return
        if (!record.fitsByteLimit()) {
            message = SIZE_WARNING
            return
        }
        val clearThought = fromComposer && selectedId == null
        // A received suggestion or a related entry may point outside the current filter.
        val returnToPending = trail.isEmpty() && pendingRoot == record.id && selectedId == record.id &&
            record.reviewed && selected?.reviewed == false
        val now = record.nextUpdate(System.currentTimeMillis())
        val new = record.createdAt == 0L
        val saved = record.copy(
            title = if (suggestion != null || fromComposer) record.title else record.title.trim(),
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
                if (project != null && project != saved.projectKey) openProject(saved.projectKey)
                if (suggestion != null) message = "已追加到原记录的「下一步」。"
                if (fromComposer) {
                    if (clearThought) thought = "" else answers.remove(saved.id)
                }
                if (selectedId != saved.id) {
                    trail.clear()
                    pendingRoot = null
                }
                if (new || suggestion != null) stopSearch()
                composerSuggestion = false
                draft = null
                suggestion = null
                selectedId = saved.id.takeUnless { returnToPending }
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
