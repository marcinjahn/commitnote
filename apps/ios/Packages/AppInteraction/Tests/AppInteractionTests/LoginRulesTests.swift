import AppInteraction
import NativeCoreAPI
import XCTest

final class LoginRulesTests: XCTestCase {
    private let capabilities = ProviderCapabilities(
        atomicCommits: .native, historyRemoval: false, blobPreUpload: false,
        observedRateLimit: false, sharing: .init(maxImages: 0, needsExtraTokenPermissions: false),
        repositoryLink: false, dataDeletion: .app)

    private func forge(_ id: ProviderId, _ name: String) -> ProviderView {
        ProviderView(
            id: id, name: name, capabilities: capabilities,
            loginMethod: .accessTokenAndRepository(
                AccessTokenLogin(
                    accessTokenHint: "", accessTokenCreationUrl: "", repositoryCreationUrl: "")))
    }

    private var native: ProviderView {
        ProviderView(
            id: .native, name: "Native storage", capabilities: capabilities,
            loginMethod: .notesRepoId)
    }

    private func providers(_ list: [ProviderView], lastUsed: ProviderId? = nil) -> LoginProviders {
        LoginProviders(providers: list, lastUsed: lastUsed)
    }

    func testKeepsProviderOrder() {
        let list = [native, forge(.github, "GitHub"), forge(.gitlab, "GitLab")]
        XCTAssertEqual(providers(list).providers.map(\.id), [.native, .github, .gitlab])
    }

    func testPreselectsLastUsedProviderWhenListed() {
        let list = [native, forge(.github, "GitHub"), forge(.gitlab, "GitLab")]
        XCTAssertEqual(providers(list, lastUsed: .gitlab).preferredProvider, .gitlab)
        XCTAssertEqual(providers(list, lastUsed: .native).preferredProvider, .native)
    }

    func testPreselectsFirstProviderWithoutLastUsed() {
        let list = [native, forge(.github, "GitHub")]
        XCTAssertEqual(providers(list).preferredProvider, .native)
    }

    func testPreselectsFirstProviderWhenLastUsedIsNotListed() {
        let list = [forge(.github, "GitHub"), forge(.gitlab, "GitLab")]
        XCTAssertEqual(providers(list, lastUsed: .native).preferredProvider, .github)
    }

    func testEmptyProviderList() {
        let empty = providers([], lastUsed: .github)
        XCTAssertNil(empty.preferredProvider)
        XCTAssertFalse(empty.showsPicker)
        XCTAssertEqual(empty.pickerLabel, "Git host")
        XCTAssertFalse(empty.usesNotesRepoId(.native))
        XCTAssertEqual(empty.defaultNotesRepoMode, .create)
    }

    func testPickerIsShownForMoreThanOneProvider() {
        XCTAssertFalse(providers([forge(.github, "GitHub")]).showsPicker)
        XCTAssertFalse(providers([native]).showsPicker)
        XCTAssertTrue(providers([forge(.github, "GitHub"), forge(.gitlab, "GitLab")]).showsPicker)
    }

    func testPickerLabel() {
        XCTAssertEqual(
            providers([forge(.github, "GitHub"), forge(.gitlab, "GitLab")]).pickerLabel, "Git host")
        XCTAssertEqual(providers([native, forge(.github, "GitHub")]).pickerLabel, "Storage")
        XCTAssertEqual(providers([forge(.github, "GitHub"), native]).pickerLabel, "Storage")
    }

    func testUsesNotesRepoId() {
        let list = providers([native, forge(.github, "GitHub")])
        XCTAssertTrue(list.usesNotesRepoId(.native))
        XCTAssertFalse(list.usesNotesRepoId(.github))
        XCTAssertFalse(list.usesNotesRepoId(.gitlab))
        XCTAssertFalse(list.usesNotesRepoId(nil))
    }

    func testDefaultModeIsOpenOnlyWhenLastUsedUsesNotesRepoId() {
        let list = [native, forge(.github, "GitHub")]
        XCTAssertEqual(providers(list, lastUsed: .native).defaultNotesRepoMode, .open)
        XCTAssertEqual(providers(list, lastUsed: .github).defaultNotesRepoMode, .create)
        XCTAssertEqual(providers(list).defaultNotesRepoMode, .create)
        XCTAssertEqual(
            providers([forge(.github, "GitHub")], lastUsed: .native).defaultNotesRepoMode, .create)
        XCTAssertEqual(NotesRepoMode.defaultMode(lastUsedUsesNotesRepoId: true), .open)
        XCTAssertEqual(NotesRepoMode.defaultMode(lastUsedUsesNotesRepoId: false), .create)
    }

    func testCreateValidation() {
        XCTAssertEqual(
            NotesRepoValidation.create(passphrase: "", repeated: ""), "Create a passphrase.")
        XCTAssertEqual(
            NotesRepoValidation.create(passphrase: "  \n", repeated: "  \n"), "Create a passphrase.")
        XCTAssertEqual(
            NotesRepoValidation.create(passphrase: "secret", repeated: "Secret"),
            "Passphrases do not match.")
        XCTAssertEqual(
            NotesRepoValidation.create(passphrase: "secret", repeated: ""),
            "Passphrases do not match.")
        XCTAssertNil(NotesRepoValidation.create(passphrase: "secret", repeated: "secret"))
    }

    func testOpenValidation() {
        XCTAssertEqual(
            NotesRepoValidation.open(notesRepoId: "", passphrase: "secret"),
            "Enter the notes repo ID.")
        XCTAssertEqual(
            NotesRepoValidation.open(notesRepoId: " \t", passphrase: ""), "Enter the notes repo ID.")
        XCTAssertEqual(
            NotesRepoValidation.open(notesRepoId: "abcd", passphrase: ""), "Enter the passphrase.")
        XCTAssertEqual(
            NotesRepoValidation.open(notesRepoId: "abcd", passphrase: "  "), "Enter the passphrase.")
        XCTAssertNil(NotesRepoValidation.open(notesRepoId: "abcd", passphrase: "secret"))
    }

    func testTrimmedNotesRepoIdOnlyTrimsWhitespace() {
        XCTAssertEqual(
            NotesRepoValidation.trimmedNotesRepoId("  7K3M-9q2x\n"), "7K3M-9q2x")
        XCTAssertEqual(NotesRepoValidation.trimmedNotesRepoId("ab cd"), "ab cd")
        XCTAssertEqual(NotesRepoValidation.trimmedNotesRepoId(" \n"), "")
    }

    func testTagline() {
        XCTAssertEqual(
            LoginTagline.text(for: .notesRepoId), "Encrypted markdown notes that only you can read.")
        XCTAssertEqual(
            LoginTagline.text(
                for: forge(.github, "GitHub").loginMethod),
            "Encrypted markdown notes in your own git repository.")
        XCTAssertEqual(
            LoginTagline.text(for: nil), "Encrypted markdown notes in your own git repository.")
    }
}
