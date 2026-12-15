package io.github.marcinjahn.commitnote.flows

import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import io.github.marcinjahn.commitnote.MainActivity
import io.github.marcinjahn.commitnote.testing.AppComposeRule
import io.github.marcinjahn.commitnote.testing.SAMPLE_PASSPHRASE
import io.github.marcinjahn.commitnote.testing.TestApp
import io.github.marcinjahn.commitnote.testing.awaitNoTag
import io.github.marcinjahn.commitnote.testing.awaitTag
import io.github.marcinjahn.commitnote.testing.logInToSampleTree
import io.github.marcinjahn.commitnote.testing.openFromSettings
import io.github.marcinjahn.commitnote.testing.tap
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = TestApp::class, sdk = [Config.NEWEST_SDK], qualifiers = "w320dp-h640dp-mdpi")
class DeleteAllDataFlowTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun aForgeSessionGetsAMessageWithCloseAndLogOut() {
        compose.logInToSampleTree()

        compose.openFromSettings("settings-delete-all-data")
        compose.awaitTag("delete-all-data-message")
        compose.onNodeWithText("commitnote keeps no copy", substring = true).assertExists()
        compose.tap("delete-all-data-close")
        compose.awaitNoTag("delete-all-data-message")

        compose.tap("settings-delete-all-data")
        compose.awaitTag("delete-all-data-message")
        compose.tap("delete-all-data-log-out")
        compose.awaitTag("token-field")
    }

    @Test
    fun deletesTheSeededNotesRepoAndTellsSoOnTheLoginScreen() {
        compose.openSeededNotesRepo()

        compose.openFromSettings("settings-delete-all-data")
        compose.awaitTag("delete-all-data-confirm").assertIsNotEnabled()

        compose.typePassphrase("wrong passphrase")
        compose.awaitTag("delete-all-data-confirm").assertIsEnabled()
        compose.tap("delete-all-data-confirm")
        compose
            .awaitTag("delete-all-data-error")
            .assertTextEquals("Wrong passphrase. Nothing was deleted.")
        compose.awaitTag("delete-all-data-confirm").assertIsNotEnabled()

        compose.typePassphrase(SAMPLE_PASSPHRASE)
        compose.tap("delete-all-data-confirm")
        compose.awaitTag("login-notice").assertTextEquals(DELETED_NOTICE)

        compose.tap("notes-repo-mode-open")
        compose.awaitTag("notes-repo-id-field").performTextInput(SEEDED_ID)
        compose.awaitTag("notes-repo-passphrase-field").performTextInput(SAMPLE_PASSPHRASE)
        compose.tap("notes-repo-button")
        compose.awaitNoTag("login-notice")
    }

    @Test
    fun cancelLeavesTheNotesRepoInPlace() {
        compose.openSeededNotesRepo()

        compose.openFromSettings("settings-delete-all-data")
        compose.typePassphrase(SAMPLE_PASSPHRASE)
        compose.tap("delete-all-data-cancel")

        compose.awaitTag("settings-delete-all-data")
        compose.awaitNoTag("delete-all-data-confirm")
    }

    private fun AppComposeRule.openSeededNotesRepo() {
        tap("notes-repo-mode-open")
        awaitTag("notes-repo-id-field").performTextInput(SEEDED_ID)
        awaitTag("notes-repo-passphrase-field").performTextInput(SAMPLE_PASSPHRASE)
        tap("notes-repo-button")
        awaitTag("tree-node-Welcome")
    }

    private fun AppComposeRule.typePassphrase(passphrase: String) {
        awaitTag("delete-all-data-passphrase").performScrollTo().performTextReplacement(passphrase)
    }

    private companion object {
        const val SEEDED_ID = "7k3m9q2x5b8d4f6h1j0n3p5r7t9v"
        const val DELETED_NOTICE =
            "Your notes repo and its shared links were deleted, and removed from this device."
    }
}
