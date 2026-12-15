package io.github.marcinjahn.commitnote.core.api

import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertInstanceOf
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test

class CoreEventTest {
    private fun event(text: String): CoreEvent {
        val message = assertInstanceOf(CoreMessage.Event::class.java, CoreWire.parse(text))
        return CoreEvent.decode(message.event)
    }

    @Test
    fun `loadingProgress decodes its step`() {
        assertEquals(
            CoreEvent.LoadingProgress(LoadingStep.DERIVING_KEYS, "Deriving keys"),
            event(
                """{"kind":"event","event":"loadingProgress","payload":{"step":"derivingKeys","message":"Deriving keys"}}""",
            ),
        )
    }

    @Test
    fun `treeChanged decodes nested folders, notes and tag options`() {
        val decoded =
            event(
                """{"kind":"event","event":"treeChanged","payload":{"tree":[""" +
                    """{"kind":"folder","name":"Work","path":["Work"],""" +
                    """"noteCount":1,"children":[""" +
                    """{"kind":"note","name":"Plan","path":["Work","Plan"],""" +
                    """"colorTag":"blue","shared":false}]},""" +
                    """{"kind":"note","name":"Todo","path":["Todo"],""" +
                    """"colorTag":null,"shared":true}],""" +
                    """"tagFilter":null,"usedTags":["blue"],"tagsWritable":true,""" +
                    """"tagOptions":[{"tag":"blue","label":"Blue"}]}}""",
            )

        assertEquals(
            CoreEvent.TreeChanged(
                tree =
                    listOf(
                        TreeNode.Folder(
                            "Work",
                            listOf("Work"),
                            1,
                            listOf(
                                TreeNode.Note("Plan", listOf("Work", "Plan"), ColorTag.BLUE, false),
                            ),
                        ),
                        TreeNode.Note("Todo", listOf("Todo"), null, true),
                    ),
                tagFilter = null,
                usedTags = listOf(ColorTag.BLUE),
                tagsWritable = true,
                tagOptions = listOf(TagOptionView(ColorTag.BLUE, "Blue")),
            ),
            decoded,
        )
    }

    @Test
    fun `treeChanged allows an absent tree`() {
        val decoded =
            event(
                """{"kind":"event","event":"treeChanged","payload":{"tree":null,""" +
                    """"tagFilter":null,"usedTags":[],"tagsWritable":false,"tagOptions":[]}}""",
            )

        assertEquals(
            CoreEvent.TreeChanged(null, null, emptyList(), false, emptyList()),
            decoded,
        )
    }

    @Test
    fun `sessionEnded decodes each reason and its notice`() {
        assertEquals(
            CoreEvent.SessionEnded(SessionEndReason.LOGGED_OUT, null),
            event(
                """{"kind":"event","event":"sessionEnded","payload":{"reason":"loggedOut","notice":null}}""",
            ),
        )
        assertEquals(
            CoreEvent.SessionEnded(SessionEndReason.DATA_DELETED, "All data was deleted."),
            event(
                """{"kind":"event","event":"sessionEnded","payload":""" +
                    """{"reason":"dataDeleted","notice":"All data was deleted."}}""",
            ),
        )
        assertEquals(
            CoreEvent.SessionEnded(SessionEndReason.REMOVED_FROM_DEVICE, null),
            event(
                """{"kind":"event","event":"sessionEnded","payload":{"reason":"removedFromDevice","notice":null}}""",
            ),
        )
    }

    @Test
    fun `notesRepoGone decodes its texts`() {
        assertEquals(
            CoreEvent.NotesRepoGone(
                "Gone",
                "It no longer exists.",
                "Export notes",
                "Remove from this device",
            ),
            event(
                """{"kind":"event","event":"notesRepoGone","payload":{"title":"Gone",""" +
                    """"message":"It no longer exists.","exportLabel":"Export notes",""" +
                    """"removeLabel":"Remove from this device"}}""",
            ),
        )
    }

    @Test
    fun `notice decodes with and without an action`() {
        val plain =
            event(
                """{"kind":"event","event":"notice","payload":{"id":"n1","tone":"info",""" +
                    """"message":"Saved","persistent":false,"action":null}}""",
            )
        val undo =
            event(
                """{"kind":"event","event":"notice","payload":{"id":"n2","tone":"success",""" +
                    """"message":"Trashed","persistent":true,"action":{"kind":"undo","label":"Undo"}}}""",
            )
        val open =
            event(
                """{"kind":"event","event":"notice","payload":{"id":"n3","tone":"warning",""" +
                    """"message":"Copy","persistent":false,""" +
                    """"action":{"kind":"openNote","label":"Open note","path":["A"]}}}""",
            )

        assertEquals(CoreEvent.Notice("n1", NoticeTone.INFO, "Saved", false, null), plain)
        assertEquals(
            CoreEvent.Notice("n2", NoticeTone.SUCCESS, "Trashed", true, NoticeAction.Undo("Undo")),
            undo,
        )
        assertEquals(
            CoreEvent.Notice(
                "n3",
                NoticeTone.WARNING,
                "Copy",
                false,
                NoticeAction.OpenNote("Open note", listOf("A")),
            ),
            open,
        )
    }

    @Test
    fun `noticeCleared decodes its id`() {
        assertEquals(
            CoreEvent.NoticeCleared("n1"),
            event("""{"kind":"event","event":"noticeCleared","payload":{"id":"n1"}}"""),
        )
    }

    @Test
    fun `syncStateChanged decodes a nested sync state and the last refresh error`() {
        val decoded =
            event(
                """{"kind":"event","event":"syncStateChanged","payload":{"online":false,""" +
                    """"refreshing":false,"treeLoaded":true,""" +
                    """"lastRefreshError":{"kind":"network","message":"offline",""" +
                    """"transient":true},""" +
                    """"state":{"kind":"out-of-sync","reason":"pending"},"label":"Offline",""" +
                    """"status":null,"unsavedCount":2,"canRetry":true,""" +
                    """"unsavedMenu":[{"id":"u1","label":"Note","path":["A"]}]}}""",
            ) as CoreEvent.SyncStateChanged

        assertEquals(SyncState.OutOfSync(OutOfSyncReason.PENDING), decoded.state)
        assertEquals(CoreErrorKind.NETWORK, decoded.lastRefreshError?.kind)
        assertEquals(listOf(SyncStatusMenuItem("u1", "Note", listOf("A"))), decoded.unsavedMenu)
    }

    @Test
    fun `sharesChanged decodes automatic updates, their failure and their actions`() {
        val decoded =
            event(
                """{"kind":"event","event":"sharesChanged","payload":{"shares":[""" +
                    """{"id":"s1","title":"Plan","label":null,"date":"Updated today",""" +
                    """"passwordProtected":false,"autoUpdate":true,""" +
                    """"autoUpdateFailure":"The link no longer exists.",""" +
                    """"link":"https://s/1","password":null,"notePath":["Plan"],""" +
                    """"menuLabel":"Actions for Plan","actions":[""" +
                    """{"id":"auto-update-off","label":"Stop keeping up to date",""" +
                    """"disabled":false,"destructive":false}]},""" +
                    """{"id":"s2","title":"Todo","label":"For Sam","date":"Shared today",""" +
                    """"passwordProtected":true,"autoUpdate":false,"autoUpdateFailure":null,""" +
                    """"link":"https://s/2","password":"pw","notePath":null,""" +
                    """"menuLabel":"Actions for For Sam","actions":[""" +
                    """{"id":"update","label":"Update to current version",""" +
                    """"disabled":true,"destructive":false},""" +
                    """{"id":"auto-update-on","label":"Keep up to date",""" +
                    """"disabled":false,"destructive":false}]}],""" +
                    """"unreadable":null,"updatingId":"s1","copy":{""" +
                    """"explanation":"e","labelField":"l","passwordField":"p",""" +
                    """"passwordHint":"h","autoUpdateField":"Keep up to date",""" +
                    """"autoUpdateHint":"ah","keptUpToDate":"Kept up to date",""" +
                    """"notUpToDate":"Not up to date","create":"c","creating":"cg",""" +
                    """"createAnother":"ca","shareLink":"sl","sharePassword":"sp",""" +
                    """"sharedLinksTitle":"t","sharedLinksEmpty":"em",""" +
                    """"passwordProtected":"pp","updating":"u","linkCopied":"lc",""" +
                    """"passwordCopied":"pc",""" +
                    """"revoke":{"title":"rt","message":"rm","confirmLabel":"rc"},""" +
                    """"rename":{"title":"nt","fieldLabel":"nf","confirmLabel":"nc"},""" +
                    """"sharedVersionTitle":"sv","loadingSharedVersion":"lsv"}}}""",
            )

        assertEquals(
            CoreEvent.SharesChanged(
                shares =
                    listOf(
                        ShareRowView(
                            id = "s1",
                            title = "Plan",
                            label = null,
                            date = "Updated today",
                            passwordProtected = false,
                            autoUpdate = true,
                            autoUpdateFailure = "The link no longer exists.",
                            link = "https://s/1",
                            password = null,
                            notePath = listOf("Plan"),
                            menuLabel = "Actions for Plan",
                            actions =
                                listOf(
                                    ShareActionView(
                                        ShareActionId.AUTO_UPDATE_OFF,
                                        "Stop keeping up to date",
                                        disabled = false,
                                        destructive = false,
                                    ),
                                ),
                        ),
                        ShareRowView(
                            id = "s2",
                            title = "Todo",
                            label = "For Sam",
                            date = "Shared today",
                            passwordProtected = true,
                            autoUpdate = false,
                            autoUpdateFailure = null,
                            link = "https://s/2",
                            password = "pw",
                            notePath = null,
                            menuLabel = "Actions for For Sam",
                            actions =
                                listOf(
                                    ShareActionView(
                                        ShareActionId.UPDATE,
                                        "Update to current version",
                                        disabled = true,
                                        destructive = false,
                                    ),
                                    ShareActionView(
                                        ShareActionId.AUTO_UPDATE_ON,
                                        "Keep up to date",
                                        disabled = false,
                                        destructive = false,
                                    ),
                                ),
                        ),
                    ),
                unreadable = null,
                updatingId = "s1",
                copy =
                    ShareCopy(
                        explanation = "e",
                        labelField = "l",
                        passwordField = "p",
                        passwordHint = "h",
                        autoUpdateField = "Keep up to date",
                        autoUpdateHint = "ah",
                        keptUpToDate = "Kept up to date",
                        notUpToDate = "Not up to date",
                        create = "c",
                        creating = "cg",
                        createAnother = "ca",
                        shareLink = "sl",
                        sharePassword = "sp",
                        sharedLinksTitle = "t",
                        sharedLinksEmpty = "em",
                        passwordProtected = "pp",
                        updating = "u",
                        linkCopied = "lc",
                        passwordCopied = "pc",
                        revoke = ShareCopy.ConfirmCopy("rt", "rm", "rc"),
                        rename = ShareCopy.RenameCopy("nt", "nf", "nc"),
                        sharedVersionTitle = "sv",
                        loadingSharedVersion = "lsv",
                    ),
            ),
            decoded,
        )
    }

    @Test
    fun `launchAction decodes its action`() {
        assertEquals(
            CoreEvent.LaunchAction(LaunchAction.SEARCH),
            event("""{"kind":"event","event":"launchAction","payload":{"action":"search"}}"""),
        )
    }

    @Test
    fun `no event name of the API is reported as unknown`() {
        for (name in CoreNames.events) {
            val failure =
                runCatching {
                    CoreEvent.decode(RawEvent(name, JsonObject(emptyMap())))
                }.exceptionOrNull()

            assertFalse(
                failure is CoreMessageException &&
                    failure.reason == CoreMessageException.Reason.UNKNOWN_EVENT,
                name,
            )
        }
    }

    @Test
    fun `an event name outside the API is rejected`() {
        val error =
            assertThrows(CoreMessageException::class.java) {
                event("""{"kind":"event","event":"mysteryHappened","payload":{}}""")
            }

        assertEquals(CoreMessageException.Reason.UNKNOWN_EVENT, error.reason)
    }

    @Test
    fun `a typed event with the wrong shape is rejected`() {
        val error =
            assertThrows(CoreMessageException::class.java) {
                event(
                    """{"kind":"event","event":"loadingProgress","payload":{"step":"mystery","message":"m"}}""",
                )
            }

        assertEquals(CoreMessageException.Reason.SHAPE, error.reason)
    }
}
