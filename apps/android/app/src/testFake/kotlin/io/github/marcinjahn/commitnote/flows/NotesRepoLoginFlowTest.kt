package io.github.marcinjahn.commitnote.flows

import android.content.ClipboardManager
import android.content.Context
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ApplicationProvider
import io.github.marcinjahn.commitnote.MainActivity
import io.github.marcinjahn.commitnote.core.api.CoreCommands
import io.github.marcinjahn.commitnote.core.api.Empty
import io.github.marcinjahn.commitnote.testing.AppComposeRule
import io.github.marcinjahn.commitnote.testing.SAMPLE_PASSPHRASE
import io.github.marcinjahn.commitnote.testing.TestApp
import io.github.marcinjahn.commitnote.testing.awaitApp
import io.github.marcinjahn.commitnote.testing.awaitTag
import io.github.marcinjahn.commitnote.testing.awaitText
import io.github.marcinjahn.commitnote.testing.core
import io.github.marcinjahn.commitnote.testing.logInToSampleTree
import io.github.marcinjahn.commitnote.testing.openFromMainMenu
import io.github.marcinjahn.commitnote.testing.openFromSettings
import io.github.marcinjahn.commitnote.testing.tap
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = TestApp::class, sdk = [Config.NEWEST_SDK], qualifiers = "w320dp-h640dp-mdpi")
class NotesRepoLoginFlowTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun createsANotesRepoShowsItsIdAndOpensItAgain() {
        compose.awaitText("Storage")
        compose.awaitTag("provider-native").assertIsSelected()
        compose.awaitTag("notes-repo-mode-create").assertIsSelected()

        compose.awaitTag("notes-repo-passphrase-field").performTextInput(NEW_PASSPHRASE)
        compose.awaitTag("strength-meter")
        compose.awaitTag("notes-repo-repeat-field").performTextInput("another passphrase")
        compose.tap("notes-repo-button")
        compose.awaitLoginError("Passphrases do not match.")

        compose.awaitTag("notes-repo-repeat-field").performTextReplacement(NEW_PASSPHRASE)
        compose.tap("notes-repo-button")
        val notesRepoId = compose.awaitNotesRepoId()
        assertTrue(notesRepoId, DISPLAY_FORM.matches(notesRepoId))

        compose.tap("notes-repo-copy-button")
        assertEquals(notesRepoId, clipboardText())

        compose.tap("notes-repo-continue-button")
        compose.awaitTag("new-menu")

        compose.openFromMainMenu("menu-log-out")
        compose.awaitTag("provider-native").assertIsSelected()
        compose.awaitTag("notes-repo-mode-open").assertIsSelected()
        compose.awaitTag("notes-repo-id-field").performTextInput(notesRepoId)
        compose.awaitTag("notes-repo-passphrase-field").performTextInput(NEW_PASSPHRASE)
        compose.tap("notes-repo-button")
        compose.awaitTag("new-menu")
    }

    @Test
    fun opensTheSeededNotesRepoAndShowsItsIdInSettings() {
        compose.tap("notes-repo-mode-open")
        compose.awaitTag("notes-repo-id-field").performTextInput(UNKNOWN_ID)
        compose.awaitTag("notes-repo-passphrase-field").performTextInput(SAMPLE_PASSPHRASE)
        compose.tap("notes-repo-button")
        compose.awaitLoginError(UNKNOWN_ID_MESSAGE)

        compose.awaitTag("notes-repo-id-field").performTextReplacement(SEEDED_ID)
        compose.awaitTag("notes-repo-passphrase-field").performTextReplacement("wrong passphrase")
        compose.tap("notes-repo-button")
        compose.awaitLoginError(WRONG_PASSPHRASE_MESSAGE)

        compose.awaitTag("notes-repo-passphrase-field").performTextInput(SAMPLE_PASSPHRASE)
        compose.tap("notes-repo-button")
        compose.awaitTag("tree-node-Welcome")

        compose.openFromSettings("settings-notes-repo-id-copy")
        compose
            .onAllNodes(hasText(SEEDED_DISPLAY_ID) and hasAnyAncestor(hasTestTag(SETTINGS_ROW)))
            .assertCountEquals(1)
        assertEquals(SEEDED_DISPLAY_ID, clipboardText())
    }

    @Test
    fun aForgeSessionHasNoNotesRepoIdInSettings() {
        compose.logInToSampleTree()

        compose.openFromMainMenu("menu-settings")
        compose.awaitTag("settings-change-passphrase")
        assertNull(core { send(CoreCommands.sessionNotesRepoId, Empty) }.notesRepoId)
        compose.waitForIdle()
        compose.onAllNodes(hasTestTag(SETTINGS_ROW)).assertCountEquals(0)
    }

    /** Looks through the merged tree: the ID field merges the error shown under it into itself. */
    private fun AppComposeRule.awaitLoginError(message: String) {
        awaitApp("the login error $message") {
            onAllNodes(
                hasTestTag("login-error") and hasText(message),
                useUnmergedTree = true,
            ).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun AppComposeRule.awaitNotesRepoId(): String =
        awaitTag("notes-repo-id")
            .fetchSemanticsNode()
            .config[SemanticsProperties.Text]
            .joinToString("")

    private fun clipboardText(): String =
        ApplicationProvider
            .getApplicationContext<Context>()
            .getSystemService(ClipboardManager::class.java)
            .primaryClip
            ?.getItemAt(0)
            ?.text
            ?.toString()
            .orEmpty()

    private companion object {
        const val NEW_PASSPHRASE = "a long passphrase for a new notes repo"
        const val SEEDED_ID = "7k3m9q2x5b8d4f6h1j0n3p5r7t9v"
        const val SEEDED_DISPLAY_ID = "7k3m-9q2x-5b8d-4f6h-1j0n-3p5r-7t9v"
        const val UNKNOWN_ID = "zzzzzzzzzzzzzzzzzzzzzzzzzzzz"
        const val UNKNOWN_ID_MESSAGE = "No notes repo has this ID. Check the ID and try again."
        const val WRONG_PASSPHRASE_MESSAGE = "Wrong passphrase."
        const val SETTINGS_ROW = "settings-notes-repo-id"
        val DISPLAY_FORM = Regex("([a-z0-9]{4}-){6}[a-z0-9]{4}")
    }
}
