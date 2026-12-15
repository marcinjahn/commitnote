import XCTest

final class LoginFlowTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    func testLogInUnlockBrowseReadAndLogOut() {
        let app = launchApp(reset: true)
        logInToNotes(in: app)

        expandFolder("Journal", in: app)

        let welcome = note("Welcome", in: app)
        waitFor(welcome)
        welcome.tap()
        waitFor(app.element("note-editor"))

        if !isPad {
            app.navigationBars.buttons.element(boundBy: 0).tap()
        }
        let tree = app.element("notes-tree")
        waitFor(tree)
        tree.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15))
            .press(forDuration: 0.1, thenDragTo: tree.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)))
        waitFor(app.element("notes-tree"))
        waitFor(note("Welcome", in: app))

        app.buttons["notes-menu-button"].tap()
        let logOut = app.buttons["log-out-button"]
        waitFor(logOut)
        logOut.tap()
        waitFor(loginScreen(in: app))
    }

    func testRememberedSessionResumes() {
        let app = launchApp(reset: true)
        logInToNotes(in: app)
        app.terminate()

        let relaunched = launchApp(reset: false)
        waitFor(relaunched.element("notes-tree"), timeout: 60)
        XCTAssertFalse(loginScreen(in: relaunched).exists)
    }

    func testInitialiseEmptyRepository() {
        let app = launchApp(reset: true)
        submitToken(Fixture.token, in: app)
        pickRepository(Fixture.empty, in: app)
        waitFor(app.element("init-description"))

        typeNewPassphrase(app.secureTextFields["init-passphrase-field"], "short passphrase", in: app)
        let strength = app.element("init-strength")
        waitFor(strength)
        XCTAssertTrue(strength.text.contains("Passphrase strength:"), strength.text)

        let repeatField = app.secureTextFields["init-repeat-field"]
        typeNewPassphrase(repeatField, "different", in: app)
        tapRevealed(app.buttons["init-submit-button"], in: app)
        let mismatch = app.staticTexts["Passphrases do not match."]
        waitFor(mismatch)

        typeNewPassphrase(repeatField, "short passphrase", replacing: "different".count, in: app)
        tapRevealed(app.buttons["init-submit-button"], in: app)
        let empty = app.element("notes-empty")
        waitFor(empty)
        XCTAssertEqual(empty.label, "No notes yet, create one")
    }

    func testNewerFormatIsRefused() {
        let app = launchApp(reset: true)
        submitToken(Fixture.token, in: app)
        pickRepository(Fixture.newer, in: app)
        let error = app.element("login-error")
        waitFor(error)
        XCTAssertTrue(error.text.contains("Update the app"), error.text)
    }

    func testPublicRepositoryWarning() {
        let app = launchApp(reset: true)
        submitToken(Fixture.token, in: app)
        pickRepository(Fixture.publicEmpty, in: app)
        waitFor(app.element("login-public-warning"))
    }

    func testCreateAndOpenNotesRepo() {
        let app = launchApp(reset: true)
        chooseSegment("Native storage", of: "login-provider-picker", in: app)
        chooseSegment("Create a notes repo", of: "login-notes-repo-mode-picker", in: app)
        typeNewPassphrase(app.secureTextFields["notes-repo-passphrase-field"], Fixture.passphrase, in: app)
        waitFor(app.element("notes-repo-strength"))
        typeNewPassphrase(app.secureTextFields["notes-repo-repeat-field"], Fixture.passphrase, in: app)
        tapRevealed(app.buttons["notes-repo-submit-button"], in: app)

        let createdId = app.element("notes-repo-created-id")
        waitFor(createdId, timeout: 60)
        let notesRepoId = createdId.label
        XCTAssertNotNil(
            notesRepoId.range(of: "^[0-9a-z]{4}(-[0-9a-z]{4}){6}$", options: .regularExpression),
            "The notes repo ID in display form")
        XCTAssertTrue(app.buttons["notes-repo-copy-button"].exists)
        tapRevealed(app.buttons["notes-repo-continue-button"], in: app)
        waitFor(app.element("notes-empty"), timeout: 60)

        logOutFromTree(in: app)
        let provider = app.segmentedControls["login-provider-picker"].buttons["Native storage"]
        let mode = app.segmentedControls["login-notes-repo-mode-picker"].buttons["Open a notes repo"]
        waitFor(provider)
        XCTAssertTrue(poll(timeout: 10) { provider.isSelected }, "Native storage is preselected after logout")
        waitFor(mode)
        XCTAssertTrue(poll(timeout: 10) { mode.isSelected }, "Open a notes repo is preselected after logout")
        openNotesRepo(notesRepoId, passphrase: "wrong passphrase", in: app)
        waitFor(app.element("login-error"), timeout: 60)
        typeNewPassphrase(app.secureTextFields["notes-repo-passphrase-field"], Fixture.passphrase, in: app)
        tapRevealed(app.buttons["notes-repo-submit-button"], in: app)
        waitFor(app.element("notes-empty"), timeout: 60)

        logOutFromTree(in: app)
        openNotesRepo(Fixture.notesRepoId, passphrase: Fixture.passphrase, in: app)
        waitFor(app.element("notes-tree"), timeout: 60)
        openSettings(in: app)
        revealInSettings(app.element("settings-notes-repo-id"), tappable: false, in: app)
    }

    private func logOutFromTree(in app: XCUIApplication) {
        hittable(app.buttons.matching(identifier: "notes-menu-button")).tap()
        let logOut = app.buttons["log-out-button"]
        waitFor(logOut)
        logOut.tap()
        waitFor(loginScreen(in: app))
    }

    func testInvalidToken() {
        let app = launchApp(reset: true)
        submitToken("invalid-token", in: app)
        waitFor(app.element("login-error"))
    }
}
