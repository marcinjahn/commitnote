package io.github.marcinjahn.commitnote.core.api

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class CommandShapesTest {
    private fun <P, R> CoreCommand<P, R>.result(json: String): R =
        decodeResult(CoreWire.json.parseToJsonElement(json))

    private val repository =
        RepositoryView("owner/repo", "https://github.com/owner/repo", true, null)

    @Test
    fun `secrets serialize as plain strings and never show in toString`() {
        val params = LoginListRepositoriesParams(ProviderId.GITHUB, Secret("ghp_token"))

        assertEquals(
            """{"id":1,"command":"login.listRepositories","params":{"provider":"github","accessToken":"ghp_token"}}""",
            CoreCommands.loginListRepositories.encodeRequest(1, params),
        )
        assertFalse(params.toString().contains("ghp_token"))
        assertFalse(Secret("ghp_token").toString().contains("ghp_token"))
        assertEquals("Secret(<redacted>)", Secret("x").toString())
        assertEquals(Secret("x"), Secret("x"))
    }

    @Test
    fun `analytics visit sends the screen width, or an explicit null`() {
        assertEquals(
            """{"id":1,"command":"analytics.visit","params":{"screenWidth":411}}""",
            CoreCommands.analyticsVisit.encodeRequest(1, AnalyticsVisitParams(411)),
        )
        assertEquals(
            """{"id":2,"command":"analytics.visit","params":{"screenWidth":null}}""",
            CoreCommands.analyticsVisit.encodeRequest(2, AnalyticsVisitParams(null)),
        )
    }

    @Test
    fun `login unlock and initialize decode the loggedIn marker`() {
        assertEquals(LoggedIn.Done, CoreCommands.loginUnlock.result("""{"kind":"loggedIn"}"""))
        assertEquals(LoggedIn.Done, CoreCommands.loginInitialize.result("""{"kind":"loggedIn"}"""))
    }

    @Test
    fun `notes repo commands encode the provider and decode the results`() {
        assertEquals(
            """{"id":1,"command":"login.createNotesRepo","params":{"provider":"native","passphrase":"pass"}}""",
            CoreCommands.loginCreateNotesRepo.encodeRequest(
                1,
                LoginCreateNotesRepoParams(ProviderId.NATIVE, Secret("pass")),
            ),
        )
        assertEquals(
            LoginCreateNotesRepoResult.Done("abcd-efgh-jkmn-pqrs-tvwx-yz01-2345"),
            CoreCommands.loginCreateNotesRepo.result(
                """{"kind":"loggedIn","notesRepoId":"abcd-efgh-jkmn-pqrs-tvwx-yz01-2345"}""",
            ),
        )
        assertEquals(
            """{"id":2,"command":"login.openNotesRepo","params":{"provider":"native","notesRepoId":"abcd-efgh-jkmn-pqrs-tvwx-yz01-2345","passphrase":"pass"}}""",
            CoreCommands.loginOpenNotesRepo.encodeRequest(
                2,
                LoginOpenNotesRepoParams(
                    ProviderId.NATIVE,
                    "abcd-efgh-jkmn-pqrs-tvwx-yz01-2345",
                    Secret("pass"),
                ),
            ),
        )
        assertEquals(
            LoggedIn.Done,
            CoreCommands.loginOpenNotesRepo.result("""{"kind":"loggedIn"}"""),
        )
    }

    @Test
    fun `providers list decodes capabilities and both login methods`() {
        val result =
            CoreCommands.providersList
                .result(
                    """{"providers":[
                {"id":"github","name":"GitHub",
                "capabilities":{"atomicCommits":"native","historyRemoval":true,"blobPreUpload":true,
                "observedRateLimit":true,"sharing":{"maxImages":20,"needsExtraTokenPermissions":true},
                "repositoryLink":true,
                "dataDeletion":{"by":"user","shareNoun":"secret gists","repositoryDeleteHint":"open its Settings"}},
                "loginMethod":{"kind":"access-token-and-repository","accessTokenHint":"ghp_...",
                "accessTokenCreationUrl":"https://github.com/settings/tokens",
                "repositoryCreationUrl":"https://github.com/new"}},
                {"id":"gitlab","name":"GitLab",
                "capabilities":{"atomicCommits":"afterSetup","historyRemoval":false,"blobPreUpload":false,
                "observedRateLimit":true,"sharing":{"maxImages":9,"needsExtraTokenPermissions":false},
                "repositoryLink":true,
                "dataDeletion":{"by":"user","shareNoun":"snippets","repositoryDeleteHint":"open Settings, General"}},
                "loginMethod":{"kind":"notes-repo-id"}},
                {"id":"native","name":"Native storage",
                "capabilities":{"atomicCommits":"native","historyRemoval":true,"blobPreUpload":true,
                "observedRateLimit":true,"sharing":{"maxImages":9,"needsExtraTokenPermissions":false},
                "repositoryLink":true,
                "dataDeletion":{"by":"app"}},
                "loginMethod":{"kind":"notes-repo-id"}}]}""",
                ).providers

        val github = result[0]
        assertEquals(AtomicCommits.NATIVE, github.capabilities.atomicCommits)
        assertEquals(
            DataDeletionCapability.User("secret gists", "open its Settings"),
            github.capabilities.dataDeletion,
        )
        assertEquals(SharingCapability(20, true), github.capabilities.sharing)
        assertEquals(
            LoginMethodView.AccessTokenAndRepository(
                "ghp_...",
                "https://github.com/settings/tokens",
                "https://github.com/new",
            ),
            github.accessTokenLogin,
        )
        val gitlab = result[1]
        assertEquals(AtomicCommits.AFTER_SETUP, gitlab.capabilities.atomicCommits)
        assertFalse(gitlab.capabilities.historyRemoval)
        assertEquals(LoginMethodView.NotesRepoId, gitlab.loginMethod)
        assertNull(gitlab.accessTokenLogin)
        val native = result[2]
        assertEquals(ProviderId.NATIVE, native.id)
        assertEquals(DataDeletionCapability.App, native.capabilities.dataDeletion)
        assertEquals(LoginMethodView.NotesRepoId, native.loginMethod)
    }

    @Test
    fun `listRepositories decodes the listings`() {
        val result =
            CoreCommands.loginListRepositories.result(
                """{"repositories":[{"url":"https://github.com/o/r","label":"o/r","private":true}]}""",
            )

        assertEquals(
            LoginListRepositoriesResult(
                listOf(RepositoryListing("https://github.com/o/r", "o/r", true)),
            ),
            result,
        )
    }

    @Test
    fun `inspectRepository decodes each variant`() {
        val view =
            """{"label":"owner/repo","url":"https://github.com/owner/repo",""" +
                """"private":true,"publicWarning":null}"""

        assertEquals(
            LoginInspectRepositoryResult.NotesRepo(repository),
            CoreCommands.loginInspectRepository.result(
                """{"kind":"notesRepo","repository":$view}""",
            ),
        )
        assertEquals(
            LoginInspectRepositoryResult.Uninitialized(repository, "Set it up"),
            CoreCommands.loginInspectRepository.result(
                """{"kind":"uninitialized","repository":$view,"setUpDescription":"Set it up"}""",
            ),
        )
        assertEquals(
            LoginInspectRepositoryResult.Unusable(
                repository,
                CoreError(CoreErrorKind.FOREIGN, "m", false),
                canCheckAgain = true,
                foreignHint = null,
            ),
            CoreCommands.loginInspectRepository.result(
                """{"kind":"unusable","repository":$view,""" +
                    """"error":{"kind":"foreign","message":"m","transient":false},""" +
                    """"canCheckAgain":true,"foreignHint":null}""",
            ),
        )
    }

    @Test
    fun `session resume asks for a start from the kept tree`() {
        assertEquals(
            """{"id":1,"command":"session.resume","params":{"fromCache":true}}""",
            CoreCommands.sessionResume.encodeRequest(1, SessionResumeParams(fromCache = true)),
        )
    }

    @Test
    fun `session resume decodes each variant`() {
        assertEquals(
            SessionResumeResult.None,
            CoreCommands.sessionResume.result("""{"kind":"none"}"""),
        )
        assertEquals(
            SessionResumeResult.Resumed,
            CoreCommands.sessionResume.result("""{"kind":"resumed"}"""),
        )
        assertEquals(
            SessionResumeResult.Failed(
                CoreError(CoreErrorKind.NETWORK, "m", true),
                canRetry = true,
            ),
            CoreCommands.sessionResume.result(
                """{"kind":"failed","error":{"kind":"network","message":"m","transient":true},"canRetry":true}""",
            ),
        )
    }

    @Test
    fun `session logout decodes both outcomes`() {
        assertEquals(
            SessionLogoutResult(LogoutOutcome.LoggedOut),
            CoreCommands.sessionLogout.result("""{"outcome":{"kind":"loggedOut"}}"""),
        )
        assertEquals(
            SessionLogoutResult(LogoutOutcome.Unsaved(2, "Two unsaved")),
            CoreCommands.sessionLogout.result(
                """{"outcome":{"kind":"unsaved","count":2,"message":"Two unsaved"}}""",
            ),
        )
        assertEquals(
            """{"id":4,"command":"session.logout","params":{"anyway":true}}""",
            CoreCommands.sessionLogout.encodeRequest(4, SessionLogoutParams(true)),
        )
    }

    @Test
    fun `session notes repo id decodes an id and null`() {
        assertEquals(
            """{"id":5,"command":"session.notesRepoId","params":{}}""",
            CoreCommands.sessionNotesRepoId.encodeRequest(5, Empty),
        )
        assertEquals(
            SessionNotesRepoIdResult("abcd-efgh-jkmn-pqrs-tvwx-yz01-2345"),
            CoreCommands.sessionNotesRepoId.result(
                """{"notesRepoId":"abcd-efgh-jkmn-pqrs-tvwx-yz01-2345"}""",
            ),
        )
        assertEquals(
            SessionNotesRepoIdResult(null),
            CoreCommands.sessionNotesRepoId.result("""{"notesRepoId":null}"""),
        )
    }

    @Test
    fun `note open decodes every note state`() {
        val path = listOf("A", "B")

        assertEquals(
            NoteOpenResult(null),
            CoreCommands.noteOpen.result("""{"note":null}"""),
        )
        assertEquals(
            NoteOpenResult(OpenNote.Loading(path)),
            CoreCommands.noteOpen.result("""{"note":{"state":"loading","path":["A","B"]}}"""),
        )
        assertEquals(
            NoteOpenResult(OpenNote.Loaded(path, "# Hi", null, ColorTag.RED, false)),
            CoreCommands.noteOpen.result(
                """{"note":{"state":"loaded","path":["A","B"],"content":"# Hi","conflict":null,""" +
                    """"colorTag":"red","shared":false}}""",
            ),
        )
        assertEquals(
            NoteOpenResult(OpenNote.Trashed(path, "In trash")),
            CoreCommands.noteOpen.result(
                """{"note":{"state":"trashed","path":["A","B"],"message":"In trash"}}""",
            ),
        )
        assertEquals(
            NoteOpenResult(OpenNote.Missing(path, "Gone")),
            CoreCommands.noteOpen.result(
                """{"note":{"state":"missing","path":["A","B"],"message":"Gone"}}""",
            ),
        )
        assertEquals(
            NoteOpenResult(
                OpenNote.Failed(path, "Bad", CoreError(CoreErrorKind.UNDECRYPTABLE, "m", false)),
            ),
            CoreCommands.noteOpen.result(
                """{"note":{"state":"failed","path":["A","B"],"message":"Bad",""" +
                    """"error":{"kind":"undecryptable","message":"m","transient":false}}}""",
            ),
        )
    }

    @Test
    fun `note open decodes a loaded note with a conflict`() {
        val result =
            CoreCommands.noteOpen.result(
                """{"note":{"state":"loaded","path":["A"],"content":"c",""" +
                    """"conflict":{"otherDevice":null,"heading":"h","text":"t",""" +
                    """"keepThisLabel":"a","keepOtherLabel":"b","editMergedLabel":"c",""" +
                    """"editHint":"e","merged":"m","editing":false},"colorTag":null,"shared":true}}""",
            )

        val note = (result.note as OpenNote.Loaded)
        assertEquals(
            OpenNoteConflict(null, "h", "t", "a", "b", "c", "e", "m", false),
            note.conflict,
        )
    }

    @Test
    fun `note open and edit encode their params`() {
        assertEquals(
            """{"id":1,"command":"note.open","params":{"path":["A","B"]}}""",
            CoreCommands.noteOpen.encodeRequest(1, NoteOpenParams(listOf("A", "B"))),
        )
        assertEquals(
            """{"id":2,"command":"note.edit","params":{"path":["A"],"text":"line\nnext"}}""",
            CoreCommands.noteEdit.encodeRequest(2, NoteEditParams(listOf("A"), "line\nnext")),
        )
    }

    @Test
    fun `empty results decode from an empty object`() {
        assertEquals(Empty, CoreCommands.syncRefresh.result("{}"))
        assertEquals(Empty, CoreCommands.lifecycleSetVisible.result("{}"))
        assertEquals(
            SyncFlushResult(FlushOutcome.Saved),
            CoreCommands.syncFlush.result("""{"result":{"kind":"saved"}}"""),
        )
        assertEquals(
            SyncFlushResult(FlushOutcome.Unsaved(3)),
            CoreCommands.syncFlush.result("""{"result":{"kind":"unsaved","count":3}}"""),
        )
    }

    @Test
    fun `lifecycle commands encode their params`() {
        assertEquals(
            """{"id":6,"command":"lifecycle.setOnline","params":{"online":false}}""",
            CoreCommands.lifecycleSetOnline.encodeRequest(6, LifecycleSetOnlineParams(false)),
        )
    }

    @Test
    fun `core errors decode optional fields and keep unknown kinds`() {
        val minimal =
            CoreWire.json.decodeFromString(
                CoreError.serializer(),
                """{"kind":"notReady","message":"m","transient":false}""",
            )
        val limited =
            CoreWire.json.decodeFromString(
                CoreError.serializer(),
                """{"kind":"rateLimited","message":"m","transient":true,"retryAfterMs":1500}""",
            )
        val newer =
            CoreWire.json.decodeFromString(
                CoreError.serializer(),
                """{"kind":"newerFormat","message":"m","transient":false,"formatVersion":9}""",
            )
        val unknown =
            CoreWire.json.decodeFromString(
                CoreError.serializer(),
                """{"kind":"brandNew","message":"m","transient":false}""",
            )

        assertEquals(CoreError(CoreErrorKind.NOT_READY, "m", false), minimal)
        assertEquals(1500L, limited.retryAfterMs)
        assertNull(limited.formatVersion)
        assertEquals(9, newer.formatVersion)
        assertEquals("brandNew", unknown.kind.wireName)
        assertEquals(
            """{"kind":"brandNew","message":"m","transient":false}""",
            CoreWire.json.encodeToString(CoreError.serializer(), unknown),
        )
    }

    @Test
    fun `fake commands encode and decode`() {
        assertEquals(
            """{"id":1,"command":"fake.exportRepo","params":{"repoKey":"k"}}""",
            FakeCoreCommands.exportRepo.encodeRequest(1, FakeExportRepoParams("k")),
        )
        assertEquals(
            FakeExportRepoResult("{}"),
            FakeCoreCommands.exportRepo.result("""{"exported":"{}"}"""),
        )
        assertEquals(
            FakeExpectedSampleNotesResult(listOf(FakeSampleNote(listOf("A"), "t"))),
            FakeCoreCommands.expectedSampleNotes.result(
                """{"notes":[{"path":["A"],"text":"t"}]}""",
            ),
        )
        assertEquals(
            FakeCheckVectorsResult(2, listOf("one failed")),
            FakeCoreCommands.checkVectors.result("""{"checked":2,"failures":["one failed"]}"""),
        )
        assertEquals(
            FakeHttpRequestResult(200, mapOf("a" to "b"), "ok"),
            FakeCoreCommands.httpRequest.result(
                """{"status":200,"headers":{"a":"b"},"bodyText":"ok"}""",
            ),
        )
        assertEquals(
            FakeTimerProbeResult(listOf(0, 2)),
            FakeCoreCommands.timerProbe.result("""{"fired":[0,2]}"""),
        )
        assertEquals(
            """{"id":2,"command":"fake.timerProbe","params":{"delaysMs":[5,10],"cancelIndex":null}}""",
            FakeCoreCommands.timerProbe.encodeRequest(2, FakeTimerProbeParams(listOf(5, 10), null)),
        )
    }

    @Test
    fun `checkVectors params carry arbitrary JSON files`() {
        val files =
            mapOf(
                "primitives.json" to buildJsonObject { put("count", 1) },
                "plain.json" to JsonPrimitive("x"),
            )

        assertEquals(
            """{"id":3,"command":"fake.checkVectors","params":{"files":{"primitives.json":{"count":1},"plain.json":"x"}}}""",
            FakeCoreCommands.checkVectors.encodeRequest(3, FakeCheckVectorsParams(files)),
        )
    }

    @Test
    fun `draft commands decode the draft and each outcome`() {
        assertEquals(
            DraftStartResult(NoteDraft(listOf("Projects"), "")),
            CoreCommands.draftStart.result("""{"draft":{"parent":["Projects"],"name":""}}"""),
        )
        assertEquals(
            DraftOutcomeResult(NoteDraftOutcome.None),
            CoreCommands.draftContent.result("""{"outcome":{"kind":"none"}}"""),
        )
        assertEquals(
            DraftOutcomeResult(NoteDraftOutcome.Error("Name taken")),
            CoreCommands.draftContent.result(
                """{"outcome":{"kind":"error","message":"Name taken"}}""",
            ),
        )
        assertEquals(
            DraftOutcomeResult(NoteDraftOutcome.Created(listOf("Plan"), null)),
            CoreCommands.draftContent.result(
                """{"outcome":{"kind":"created","path":["Plan"],"fieldError":null}}""",
            ),
        )
        assertEquals(
            """{"id":2,"command":"draft.content","params":{"name":"","content":"x"}}""",
            CoreCommands.draftContent.encodeRequest(2, DraftContentParams("", "x")),
        )
    }

    @Test
    fun `share commands encode the automatic update choice`() {
        assertEquals(
            """{"id":1,"command":"share.create","params":{"path":["Plan"],"password":"pw","label":"For Sam","autoUpdate":true}}""",
            CoreCommands.shareCreate.encodeRequest(
                1,
                ShareCreateParams(listOf("Plan"), Secret("pw"), "For Sam", autoUpdate = true),
            ),
        )
        assertEquals(
            """{"id":2,"command":"share.setAutoUpdate","params":{"id":"s1","autoUpdate":false}}""",
            CoreCommands.shareSetAutoUpdate.encodeRequest(
                2,
                ShareAutoUpdateParams("s1", autoUpdate = false),
            ),
        )
        assertEquals(Empty, CoreCommands.shareSetAutoUpdate.result("{}"))
    }

    @Test
    fun `processImage decodes an encoded and a rejected image`() {
        assertEquals(
            FakeProcessImageResult(FakeProcessedImage.Encoded("image/webp", 4, 3, "AAAA")),
            FakeCoreCommands.processImage.result(
                """{"result":{"ok":true,"type":"image/webp","width":4,"height":3,"base64":"AAAA"}}""",
            ),
        )
        assertEquals(
            FakeProcessImageResult(FakeProcessedImage.Rejected("too big")),
            FakeCoreCommands.processImage.result(
                """{"result":{"ok":false,"rejection":"too big"}}""",
            ),
        )
        assertEquals(
            """{"id":1,"command":"fake.processImage","params":{"base64":"AA","type":"image/png","profile":"share"}}""",
            FakeCoreCommands.processImage.encodeRequest(
                1,
                FakeProcessImageParams("AA", "image/png", FakeImageProfile.SHARE),
            ),
        )
    }

    @Test
    fun `session removeLocalData and dataDeletion cancel send no params`() {
        assertEquals(
            """{"id":1,"command":"session.removeLocalData","params":{}}""",
            CoreCommands.sessionRemoveLocalData.encodeRequest(1, Empty),
        )
        assertEquals(
            """{"id":2,"command":"dataDeletion.cancel","params":{}}""",
            CoreCommands.dataDeletionCancel.encodeRequest(2, Empty),
        )
        assertEquals(Empty, CoreCommands.sessionRemoveLocalData.result("{}"))
        assertEquals(Empty, CoreCommands.dataDeletionCancel.result("{}"))
    }

    @Test
    fun `dataDeletion form decodes both variants`() {
        assertEquals(
            DataDeletionFormResult(
                DataDeletionForm.ByApp(
                    DataDeletionConfirmationCopy(
                        "Delete all data",
                        listOf("First", "Second"),
                        "Warning",
                        "Export notes",
                        "Prompt",
                        "Passphrase",
                        "Cancel",
                        "Delete everything",
                        "Deleting",
                    ),
                ),
            ),
            CoreCommands.dataDeletionForm.result(
                """{"form":{"kind":"byApp","copy":{"title":"Delete all data",""" +
                    """"body":["First","Second"],"warning":"Warning",""" +
                    """"exportLabel":"Export notes","passphrasePrompt":"Prompt",""" +
                    """"passphraseLabel":"Passphrase","cancelLabel":"Cancel",""" +
                    """"confirmLabel":"Delete everything","workingLabel":"Deleting"}}}""",
            ),
        )
        assertEquals(
            DataDeletionFormResult(
                DataDeletionForm.ByUser(
                    DataDeletionMessageCopy("Delete all data", listOf("Only"), "Close", "Log out"),
                ),
            ),
            CoreCommands.dataDeletionForm.result(
                """{"form":{"kind":"byUser","copy":{"title":"Delete all data","body":["Only"],""" +
                    """"closeLabel":"Close","logOutLabel":"Log out"}}}""",
            ),
        )
    }

    @Test
    fun `dataDeletion start encodes the passphrase and both commands decode every outcome`() {
        val params = PassphraseParams(Secret("secret passphrase"))

        assertEquals(
            """{"id":1,"command":"dataDeletion.start","params":{"passphrase":"secret passphrase"}}""",
            CoreCommands.dataDeletionStart.encodeRequest(1, params),
        )
        assertFalse(params.toString().contains("secret passphrase"))
        assertEquals(
            """{"id":2,"command":"dataDeletion.continue","params":{}}""",
            CoreCommands.dataDeletionContinue.encodeRequest(2, Empty),
        )

        val outcomes =
            mapOf(
                """{"kind":"deleted"}""" to DataDeletionOutcome.Deleted,
                """{"kind":"failed","message":"m","clearPassphrase":true}""" to
                    DataDeletionOutcome.Failed("m", true),
                """{"kind":"retry","message":"m","retryLabel":"Again","cancelLabel":"No"}""" to
                    DataDeletionOutcome.Retry("m", "Again", "No"),
                """{"kind":"confirmAnyway","message":"m",""" +
                    """"confirmLabel":"Yes","cancelLabel":"No"}""" to
                    DataDeletionOutcome.ConfirmAnyway("m", "Yes", "No"),
                """{"kind":"stopped"}""" to DataDeletionOutcome.Stopped,
            )
        for ((json, outcome) in outcomes) {
            assertEquals(
                DataDeletionOutcomeResult(outcome),
                CoreCommands.dataDeletionStart.result("""{"outcome":$json}"""),
            )
            assertEquals(
                DataDeletionOutcomeResult(outcome),
                CoreCommands.dataDeletionContinue.result("""{"outcome":$json}"""),
            )
        }
    }

    @Test
    fun `export notes decodes the archive with and without a notice`() {
        val archive = """{"fileName":"notes.zip","mimeType":"application/zip","base64":"UEs=""""
        assertEquals(
            ExportedArchive("notes.zip", "application/zip", "UEs=", "2 notes left out"),
            CoreCommands.exportNotes.result("""$archive,"notice":"2 notes left out"}"""),
        )
        assertEquals(
            ExportedArchive("notes.zip", "application/zip", "UEs=", null),
            CoreCommands.exportNotes.result("""$archive,"notice":null}"""),
        )
        assertEquals(
            ExportedArchive("notes.zip", "application/zip", "UEs=", null),
            CoreCommands.exportNotes.result("$archive}"),
        )
    }

    @Test
    fun `deleteNotesRepo encodes the notes repo id`() {
        assertEquals(
            """{"id":1,"command":"fake.deleteNotesRepo","params":{"notesRepoId":"7k3m-9q2x-5b8d-4f6h-1j0n-3p5r-7t9v"}}""",
            FakeCoreCommands.deleteNotesRepo.encodeRequest(
                1,
                FakeDeleteNotesRepoParams("7k3m-9q2x-5b8d-4f6h-1j0n-3p5r-7t9v"),
            ),
        )
        assertEquals(Empty, FakeCoreCommands.deleteNotesRepo.result("{}"))
    }
}
