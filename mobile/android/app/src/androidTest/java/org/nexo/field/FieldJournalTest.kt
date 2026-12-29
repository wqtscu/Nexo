package org.nexo.field

import android.content.ClipData
import android.net.Uri
import androidx.activity.ComponentActivity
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
        ui.setContent { Workspace(book) }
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
        tap("取消")
        ui.onNodeWithText("编辑").assertExists()
        assertEquals(sample, persisted().single())
    }

    @Test fun writingPromptsAndProjectPickerPreserveInput() {
        launch(sample)
        ui.onNodeWithContentDescription("新建记录").performClick()
        field(0).performTextReplacement("New entry")
        field(2).performTextReplacement("Original observation")
        ui.onNodeWithText("自由记录").performScrollTo().assertIsDisplayed().performClick()
        ui.onNodeWithText("学术会议").performScrollTo().assertIsDisplayed().performClick()
        ui.onNodeWithContentDescription("选择已有项目").performScrollTo().assertIsDisplayed().performClick()
        tap(sample.project)
        tap("保存")
        awaitStore()
        val created = persisted().single { it.id != sample.id }
        assertEquals("New entry", created.title)
        assertEquals(sample.project, created.project)
        assertEquals("Original observation", created.observation)
        assertTrue(created.reason.isEmpty() && created.next.isEmpty())
    }

    @Test fun firstProjectOpensTheSavedRecordAndBackOpensItsGroup() {
        launch()
        tap("项目")
        tap("新建记录")
        field(0).performTextReplacement("First note")
        field(1).performTextReplacement(" Batch A ")
        tap("保存")
        awaitStore()
        ui.onNodeWithText("编辑").assertExists()
        back()
        ui.onNodeWithText("继续记录此项目").assertExists()
        ui.onNodeWithText("First note").assertExists()
        ui.runOnIdle { assertEquals("Batch A", book.project) }
    }

    @Test fun ordinaryImportReturnsToTimelineAndProjectCreationUsesFinalName() {
        launch()
        tap("导入文字")
        val source = "Pilot\nRepeat control"
        field(0).performTextReplacement(source)
        tap("核对草稿")
        field(1).performTextReplacement("Pilot A")
        tap("保存")
        awaitStore()
        ui.onNodeWithText("编辑").assertDoesNotExist()
        tap("Pilot")
        ui.onNode(hasText(source) and !hasClickAction()).assertExists()
        tap("项目")
        tap("Pilot A")
        tap("继续记录此项目")
        ui.runOnIdle { assertEquals("Pilot A", book.draft?.project) }
        field(0).performTextReplacement("Second")
        field(1).performTextReplacement("Pilot B")
        tap("保存")
        awaitStore()
        ui.onNodeWithText("编辑").assertExists()
        back()
        ui.onNodeWithText("继续记录此项目").assertExists()
        ui.onNodeWithText("Second").assertExists()
        ui.onNodeWithText("Pilot").assertDoesNotExist()
        ui.runOnIdle { assertEquals("Pilot B", book.project) }
    }

    @Test fun creatingInTheSameProjectResetsPendingOnly() {
        launch(sample)
        tap("项目")
        tap(sample.project)
        tap("只看待跟进")
        tap("继续记录此项目")
        field(0).performTextReplacement("Second")
        tap("保存")
        awaitStore()
        ui.runOnIdle { assertFalse(book.projectPending) }
    }

    @Test fun pendingReviewReturnsToTheFilteredProject() {
        launch(sample)
        tap("项目")
        tap(sample.project)
        tap("只看待跟进")
        tap(sample.title)
        // The wide layout also shows the next step on the clickable list row.
        val next = ui.onNode(hasText(sample.next) and !hasClickAction()).getUnclippedBoundsInRoot()
        val observation = ui.onNodeWithText(sample.observation).getUnclippedBoundsInRoot()
        assertTrue(next.top < observation.top)
        tap("标记已复核")
        awaitStore()
        ui.onNodeWithText("编辑").assertDoesNotExist()
        ui.onNodeWithText(sample.title).assertDoesNotExist()
        assertTrue(persisted().single().reviewed)
        tap("只看待跟进")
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
        tap("取消")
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

    @Test fun multiItemPasteUsesOnlyTextAndProjectNextSkipsThePicker() {
        launch(sample)
        val clip = ClipData.newPlainText("test", "Pilot").apply {
            addItem(ClipData.Item(Uri.parse("content://example.invalid/private")))
            addItem(ClipData.Item("Line 2"))
        }
        ui.runOnIdle { book.paste(clip.plainItems()) }
        field(1).performClick().performImeAction()
        field(2).assertIsFocused()
        tap("保存")
        awaitStore()
        val created = persisted().single { it.id != sample.id }
        assertEquals("Pilot", created.title)
        assertEquals("Pilot\nLine 2", created.observation)
    }

    @Test fun emptyProjectAndLiteralUnfiledNameKeepSeparatePaths() {
        val named = sample.copy(project = "未归档")
        launch(named)
        tap("项目")
        tap(named.project)
        tap("继续记录此项目")
        field(0).performTextReplacement("Blank project")
        field(1).performTextReplacement("  ")
        tap("保存")
        awaitStore()
        ui.onNodeWithText("编辑").assertExists()
        back()
        ui.runOnIdle { assertEquals("", book.project) }
        ui.onNodeWithText("Blank project").assertExists()
        ui.onNodeWithText(sample.title).assertDoesNotExist()
        assertEquals(2, persisted().projects().size)
    }

    @Test fun handoffPreviewShowsExactlyWhatWillBeShared() {
        launch(sample)
        tap(sample.title)
        tap("请桌面核查")
        ui.onNodeWithText("复制记录和问题").assertIsEnabled()
        tap("原文")
        ui.onNodeWithText(sample.handoff(DesktopQuestion.Verification)).assertExists()
        tap("预览")
        ui.onNodeWithContentDescription("交接内容").performClick()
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
        ui.onNodeWithContentDescription("交接内容").performClick()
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
        ui.onNodeWithText("确认追加").assertDoesNotExist()
        ui.onNodeWithText("核对原记录").assertDoesNotExist()
        ui.onNodeWithText(original.next + "\nEdited").assertExists()
        ui.onNodeWithText(original.observation).assertExists()
        ui.onNodeWithText(original.reason).assertExists()
        ui.onNodeWithText("移回待跟进").assertExists()
        val saved = persisted().single()
        assertTrue(saved.updatedAt > original.updatedAt)
        assertEquals(original.copy(next = original.next + "\nEdited", updatedAt = saved.updatedAt), saved)
        back()
        ui.onNodeWithText("暂无待跟进事项").assertExists()
        ui.onNodeWithText(original.title).assertDoesNotExist()
        ui.runOnIdle { book.paste(reply) }
        ui.onNodeWithText("未完成").assertExists()
        ui.onNodeWithText("确认追加").assertDoesNotExist()
        assertEquals(saved, persisted().single())
    }

    @Test fun reviewedReplyAfterCancelledTrimOpensDetailAndSurvivesReload() {
        val original = sample.copy(reviewed = true)
        launch(original)
        tap(sample.title)
        tap("编辑")
        field(1).performTextReplacement(original.project + " ")
        ui.onNodeWithText("保存").assertIsNotEnabled()
        tap("取消")
        tap("跟进")
        val body = "Repeat with a second fixture"
        val reply = "Nexo · 桌面建议\r\n编号：${original.id}\r\n记录时间：${original.updatedUtc}\r\n\r\n$body"
        ui.runOnIdle { book.paste(reply) }
        ui.onNodeWithText("确认追加").assertIsEnabled().performClick()
        awaitStore()
        ui.onNodeWithText("确认追加").assertDoesNotExist()
        ui.onNodeWithText(sample.next + "\n" + body).assertExists()
        ui.onNodeWithText("移回待跟进").assertExists()
        ui.runOnIdle { book.load() }
        awaitStore()
        ui.runOnIdle {
            assertEquals(original.id, book.selectedId)
            assertEquals(sample.next + "\n" + body, book.selected?.next)
        }
        back()
        ui.onNodeWithText("暂无待跟进事项").assertExists()
        tap("现场")
        ui.onNodeWithText(sample.next + "\n" + body).assertExists()
    }

    @Test fun fullSwipeRequiresConfirmationAndNeverOpensAnotherRecord() {
        launch(sample)
        ui.onNodeWithText(sample.title).performTouchInput { swipeLeft() }
        ui.onNodeWithText(sample.title).assertIsDisplayed()
        assertEquals(sample, persisted().single())
        tap("标记已复核")
        awaitStore()
        ui.runOnIdle { assertNull(book.selectedId) }
        assertTrue(persisted().single().reviewed)
        tap("跟进")
        ui.onNodeWithText(sample.title).assertDoesNotExist()
        tap("现场")
        ui.onNodeWithText(sample.title).performTouchInput { swipeLeft() }
        tap("移回跟进")
        awaitStore()
        tap("跟进")
        ui.onNodeWithText(sample.next).assertExists()
    }

    @Test fun importerRetainsUnconfirmedTextAndDoesNotWriteOnCancel() {
        launch()
        tap("导入文字")
        ui.onNodeWithText("核对草稿").assertIsNotEnabled()
        field(0).performTextReplacement(" \n")
        tap("取消")
        tap("继续核对")
        field(0).performTextReplacement("Nexo · 桌面建议\nbroken")
        tap("核对草稿")
        ui.onNodeWithText("未完成").assertExists()
        tap("好")
        ui.runOnIdle { assertEquals("Nexo · 桌面建议\nbroken", book.importText) }
        tap("取消")
        tap("放弃导入")
        ui.onNodeWithText("先记下这一刻").assertExists()
        assertTrue(persisted().isEmpty())
    }

    @Test fun bodyWhitespaceIsAnEditAndStaleDraftCannotReplaceAnotherSave() {
        launch(sample)
        tap(sample.title)
        tap("编辑")
        field(2).performTextReplacement(sample.observation + " ")
        ui.onNodeWithText("保存").assertIsEnabled()
        val other = sample.copy(title = "New version", updatedAt = 3_000L)
        RecordStore(ui.activity.application, database).use { check(it.save(other, sample.updatedAt)) }
        tap("保存")
        awaitStore()
        ui.onNodeWithText("未完成").assertExists()
        ui.runOnIdle { assertEquals(sample.observation + " ", book.draft?.observation) }
        assertEquals(other, persisted().single())
        tap("好")
        tap("取消")
        tap("放弃修改")
        ui.onNodeWithText("编辑").assertExists()
    }
}
