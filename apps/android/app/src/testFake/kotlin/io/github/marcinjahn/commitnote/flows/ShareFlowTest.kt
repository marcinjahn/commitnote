package io.github.marcinjahn.commitnote.flows

import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performTextInput
import io.github.marcinjahn.commitnote.MainActivity
import io.github.marcinjahn.commitnote.core.api.FakeCoreCommands
import io.github.marcinjahn.commitnote.core.api.FakeFailNextParams
import io.github.marcinjahn.commitnote.core.api.FakeSaveNoteParams
import io.github.marcinjahn.commitnote.testing.SAMPLE_REPOSITORY
import io.github.marcinjahn.commitnote.testing.TestApp
import io.github.marcinjahn.commitnote.testing.awaitNoTag
import io.github.marcinjahn.commitnote.testing.awaitTag
import io.github.marcinjahn.commitnote.testing.core
import io.github.marcinjahn.commitnote.testing.logInToSampleTree
import io.github.marcinjahn.commitnote.testing.openFromMainMenu
import io.github.marcinjahn.commitnote.testing.pressBack
import io.github.marcinjahn.commitnote.testing.tap
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = TestApp::class, sdk = [Config.NEWEST_SDK], qualifiers = "w320dp-h640dp-mdpi")
class ShareFlowTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun sharesANoteWithAPasswordAndRevokesTheLink() {
        compose.logInToSampleTree()
        compose.tap("tree-node-Welcome")
        compose.tap("note-menu")
        compose.tap("note-menu-share")

        compose.awaitTag("share-password").performTextInput("correct horse")
        compose.tap("share-create")
        compose.awaitTag("share-link-text").assertIsDisplayed()
        compose.awaitTag("share-password-copy")
        compose.awaitTag("sheet-share")

        compose.pressBack()
        compose.awaitNoTag("share-sheet")
        compose.pressBack()
        compose.openFromMainMenu("menu-shared-links")
        compose.awaitTag("shared-link").assertIsDisplayed()

        compose.tap("share-row-menu")
        compose.tap("share-action-revoke")
        compose.tap("share-revoke-confirm")
        compose.awaitTag("shared-links-empty")
    }

    @Test
    fun keepsALinkUpToDateUntilItIsTurnedOffFromTheRow() {
        shareWelcomeKeptUpToDate()
        compose.awaitTag("share-kept-up-to-date").assertContentDescriptionEquals("Kept up to date")

        compose.tap("share-row-menu")
        compose.awaitTag("share-action-auto-update-off")
        compose.onAllNodes(hasTestTag("share-action-update")).assertCountEquals(0)
        compose.tap("share-action-auto-update-off")
        compose.awaitNoTag("share-kept-up-to-date")

        compose.tap("share-row-menu")
        compose.awaitTag("share-action-update")
        compose.tap("share-action-auto-update-on")
        compose.awaitTag("share-kept-up-to-date")
    }

    @Test
    fun warnsOnTheRowWhenAnAutomaticUpdateFails() {
        shareWelcomeKeptUpToDate()
        compose.awaitTag("share-kept-up-to-date")
        core {
            send(
                FakeCoreCommands.failNext,
                FakeFailNextParams(SAMPLE_REPOSITORY, "updateShare", "NotFound", 1),
            )
            send(FakeCoreCommands.saveNote, FakeSaveNoteParams(listOf("Welcome"), "Edited once\n"))
        }

        compose
            .awaitTag("share-not-up-to-date")
            .assertTextContains("Not up to date", substring = true)
    }

    @Test
    fun theNextLinkStartsWithoutAutomaticUpdates() {
        shareWelcomeKeptUpToDate()

        compose.tap("share-another")

        compose.awaitTag("share-auto-update").assertIsOff()
    }

    private fun shareWelcomeKeptUpToDate() {
        compose.logInToSampleTree()
        compose.tap("tree-node-Welcome")
        compose.tap("note-menu")
        compose.tap("note-menu-share")
        compose.awaitTag("share-auto-update").assertIsOff()
        compose.tap("share-auto-update")
        compose.awaitTag("share-auto-update").assertIsOn()
        compose.tap("share-create")
        compose.awaitTag("share-link-text")
    }
}
