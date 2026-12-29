package org.nexo.field

import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.viewModelScope
import java.util.UUID
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

class FieldJournalTest {
    @get:Rule val ui = createAndroidComposeRule<ComponentActivity>()
    private val database = "journal-test-${UUID.randomUUID()}.db"
    private lateinit var book: Notebook
    private val sample = FieldRecord(
        title = "Clamp", project = "Pilot B7", observation = "Load changed",
        reason = "After setup", next = "Check control", createdAt = 1_000, updatedAt = 2_000,
    )

    private fun launch(vararg entries: FieldRecord) {
        val app = ui.activity.application
        RecordStore(app, database).use { store -> entries.forEach { check(store.save(it, null)) } }
        ui.runOnUiThread { book = Notebook(app, database) }
        ui.setContent { MaterialTheme { Workspace(book) } }
        awaitStore()
    }

    private fun awaitStore() {
        ui.waitUntil(10_000) { !book.busy }
        ui.runOnIdle { assertFalse(book.loadFailed) }
    }

    private fun persisted() = RecordStore(ui.activity.application, database).use { it.all() }
    private fun tap(text: String) = ui.onNodeWithText(text).performClick()
    private fun field(index: Int) = ui.onAllNodes(hasSetTextAction())[index]
    private fun back() = ui.onNodeWithContentDescription("返回").performClick()

    @After fun cleanup() {
        if (::book.isInitialized) {
            ui.waitUntil(10_000) { !book.busy }
            ui.runOnUiThread { book.viewModelScope.cancel() }
        }
        ui.activity.application.deleteDatabase(database)
    }

    @Test fun unchangedEditsKeepTheExportedVersion() {
        launch(sample)
        tap(sample.title)
        tap("编辑")
        ui.onNodeWithText("保存").assertIsNotEnabled()
        field(0).performTextReplacement("Changed")
        ui.onNodeWithText("保存").assertIsEnabled()
        field(0).performTextReplacement("  Clamp  ")
        ui.onNodeWithText("保存").assertIsNotEnabled()
        ui.runOnIdle { book.saveDraft() }
        awaitStore()
        back()
        ui.onNodeWithText("编辑").assertExists()
        assertEquals(sample, persisted().single())
    }

    @Test fun writingPromptsAndProjectPickerPreserveInput() {
        launch(sample)
        tap("新建记录")
        field(0).performTextReplacement("New entry")
        field(2).performTextReplacement("Original observation")
        tap("自由记录")
        tap("学术会议")
        ui.onNodeWithContentDescription("选择已有项目").performClick()
        tap(sample.project)
        tap("保存")
        awaitStore()
        val created = persisted().single { it.id != sample.id }
        assertEquals("New entry", created.title)
        assertEquals(sample.project, created.project)
        assertEquals("Original observation", created.observation)
        assertTrue(created.reason.isEmpty() && created.next.isEmpty())
    }

    @Test fun pendingReviewReturnsToTheFilteredProject() {
        launch(sample)
        tap("项目")
        tap(sample.project)
        tap("待跟进")
        tap(sample.title)
        val next = ui.onNodeWithText(sample.next).getUnclippedBoundsInRoot()
        val observation = ui.onNodeWithText(sample.observation).getUnclippedBoundsInRoot()
        assertTrue(next.top < observation.top)
        tap("标记已复核")
        awaitStore()
        ui.onNodeWithText("编辑").assertDoesNotExist()
        ui.onNodeWithText(sample.title).assertDoesNotExist()
        assertTrue(persisted().single().reviewed)
        tap("全部")
        ui.onNodeWithText(sample.title).assertExists()
    }

    @Test fun projectSearchKeepsCountsAndInheritedDraft() {
        val other = sample.copy(id = UUID.randomUUID().toString(), title = "Older",
            project = " Pilot B7 ", reviewed = true, updatedAt = 1_000)
        launch(other, sample)
        tap("项目")
        ui.onNodeWithContentDescription("查找项目").performClick()
        field(0).performTextReplacement("clamp")
        ui.onNodeWithText("找到 0 个项目").assertExists()
        field(0).performTextReplacement("pilot")
        ui.onNodeWithText("找到 1 个项目").assertExists()
        ui.onNodeWithText("2 条记录  ·  1 条待跟进").assertExists()
        ui.onNodeWithText("最近 · Clamp").assertExists()
        tap(sample.project)
        tap("继续记录此项目")
        ui.runOnIdle { assertEquals(sample.project, book.draft?.project) }
        ui.onNodeWithText("保存").assertIsNotEnabled()
        back()
        ui.onNodeWithText("继续记录此项目").assertExists()
        assertEquals(2, persisted().size)
    }

    @Test fun importedTitleKeepsJoinedEmojiAndOriginalLines() {
        val title = "A".repeat(47) + "👩‍💻"
        val raw = "  " + title + "B\u2028second line"
        launch()
        ui.runOnIdle { book.paste(raw) }
        tap("保存")
        awaitStore()
        val entry = persisted().single()
        assertEquals(title, entry.title)
        assertEquals(raw, entry.observation)
    }

    @Test fun handoffPreviewShowsExactlyWhatWillBeShared() {
        launch(sample)
        tap(sample.title)
        tap("请桌面核查")
        ui.onNodeWithText("复制记录和问题").assertIsEnabled()
        tap("原文")
        ui.onNodeWithText(sample.handoff(DesktopQuestion.Verification)).assertExists()
        tap("预览")
        tap("仅记录")
        ui.onNodeWithText("复制记录").assertIsEnabled()
        tap("原文")
        ui.onNodeWithText(sample.asPlainText()).assertExists()
        assertEquals(sample, persisted().single())
    }

    @Test fun oversizedHandoffOnlyAllowsTheFullRecordWithoutAQuestion() {
        val entry = sample.copy(observation = "a".repeat(DESKTOP_TEXT_LIMIT))
        launch(entry)
        tap(entry.title)
        tap("请桌面核查")
        ui.onNodeWithText("复制记录和问题").assertIsNotEnabled()
        ui.onNodeWithContentDescription("分享记录和问题").assertIsNotEnabled()
        tap("仅记录")
        ui.onNodeWithText("复制记录").assertIsEnabled()
        ui.onNodeWithContentDescription("分享这条记录").assertIsEnabled()
        tap("原文")
        ui.onNodeWithText(entry.asPlainText()).assertExists()
    }

    @Test fun reviewedHandoffReopensTheOriginalAndOnlyAppendsOnce() {
        val original = sample.copy(reviewed = true, project = " Pilot B7 ")
        launch(original)
        tap("跟进")
        val reply = "Nexo · 桌面建议\n编号：${original.id}\n记录时间：${original.updatedUtc}\n\nReview"
        ui.runOnIdle { book.paste(reply) }
        ui.onNodeWithText(original.observation).assertDoesNotExist()
        tap("核对原记录")
        for (value in listOf(original.observation, original.reason, original.next)) {
            ui.onNodeWithText(value).assertExists()
        }
        field(0).performTextReplacement(original.next)
        ui.onNodeWithText("确认追加").assertIsNotEnabled()
        field(0).performTextReplacement("Edited")
        tap("确认追加")
        awaitStore()
        ui.onNodeWithText("移回待跟进").assertExists()
        val saved = persisted().single()
        assertTrue(saved.updatedAt > original.updatedAt)
        assertEquals(original.copy(next = original.next + "\nEdited", updatedAt = saved.updatedAt), saved)
        back()
        ui.runOnIdle { book.paste(reply) }
        ui.onNodeWithText("确认追加").assertDoesNotExist()
        assertEquals(saved, persisted().single())
    }
}
