package io.github.marcinjahn.commitnote.flows

import android.net.Uri
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import io.github.marcinjahn.commitnote.MainActivity
import io.github.marcinjahn.commitnote.core.api.CoreCommands
import io.github.marcinjahn.commitnote.core.api.CoreErrorKind
import io.github.marcinjahn.commitnote.core.api.Empty
import io.github.marcinjahn.commitnote.core.api.FakeCoreCommands
import io.github.marcinjahn.commitnote.core.api.FakeDeleteNotesRepoParams
import io.github.marcinjahn.commitnote.core.runtime.CoreException
import io.github.marcinjahn.commitnote.testing.AppComposeRule
import io.github.marcinjahn.commitnote.testing.SAMPLE_PASSPHRASE
import io.github.marcinjahn.commitnote.testing.TestApp
import io.github.marcinjahn.commitnote.testing.answerDocumentPicker
import io.github.marcinjahn.commitnote.testing.awaitApp
import io.github.marcinjahn.commitnote.testing.awaitNoTag
import io.github.marcinjahn.commitnote.testing.awaitTag
import io.github.marcinjahn.commitnote.testing.core
import io.github.marcinjahn.commitnote.testing.tap
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = TestApp::class, sdk = [Config.NEWEST_SDK], qualifiers = "w320dp-h640dp-mdpi")
class NotesRepoGoneFlowTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun showsTheScreenWhenTheNotesRepoIsDeletedElsewhereAndRemovesItFromTheDevice() {
        compose.openSeededNotesRepo()
        goneElsewhere()

        compose.awaitTag("notes-repo-gone-message").assertIsDisplayed()
        compose.awaitTag("notes-repo-gone-export").assertIsDisplayed()

        compose.awaitTag("notes-repo-gone-remove").performScrollTo()
        compose.tap("notes-repo-gone-remove")
        compose.awaitTag("notes-repo-mode-open")
        compose.awaitNoTag("login-notice")
        compose.awaitNoTag("notes-repo-gone-message")
    }

    @Test
    fun exportsWhatTheDeviceHoldsAndSaysWhichNotesWereLeftOut() {
        val target = folder.newFile("export.zip")
        compose.openSeededNotesRepo()
        goneElsewhere()

        compose.tap("notes-repo-gone-export")
        compose.answerDocumentPicker(Uri.fromFile(target))

        compose.awaitApp("the export to be written") { target.length() > 0 }
        compose.awaitTag("notes-repo-gone-export-notice").assertIsDisplayed()
        compose.awaitNoTag("export-error")
    }

    private fun goneElsewhere() {
        core { send(FakeCoreCommands.deleteNotesRepo, FakeDeleteNotesRepoParams(SEEDED_ID)) }
        val refresh =
            assertThrows(
                CoreException::class.java,
            ) { core { send(CoreCommands.syncRefresh, Empty) } }
        assertEquals(CoreErrorKind.NOTES_REPO_GONE, refresh.error.kind)
    }

    private fun AppComposeRule.openSeededNotesRepo() {
        tap("notes-repo-mode-open")
        awaitTag("notes-repo-id-field").performTextInput(SEEDED_ID)
        awaitTag("notes-repo-passphrase-field").performTextInput(SAMPLE_PASSPHRASE)
        tap("notes-repo-button")
        awaitTag("tree-node-Welcome")
    }

    private companion object {
        const val SEEDED_ID = "7k3m9q2x5b8d4f6h1j0n3p5r7t9v"
    }
}
