import XCTest

final class DataDeletionFlowTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    func testForgeExplainsDeletion() {
        let app = launchApp(reset: true)
        logInToNotes(in: app)
        openSettings(in: app)

        let changePassphrase = revealInSettings(app.buttons["settings-change-passphrase-button"], in: app)
        let deleteAllData = revealInSettings(app.buttons["settings-delete-all-data-button"], in: app)
        XCTAssertGreaterThan(
            deleteAllData.frame.minY, changePassphrase.frame.minY, "Delete all data follows Change passphrase")

        openDeleteAllData(in: app)
        XCTAssertFalse(app.secureTextFields["delete-all-data-passphrase"].exists, "The forge message asks for nothing")
        waitFor(app.buttons["delete-all-data-log-out"])
        tapRevealed(app.buttons["delete-all-data-close"], in: app)
        waitUntilGone(app.element("delete-all-data-screen"))
        XCTAssertTrue(app.element("settings-screen").exists, "Close returns to Settings")
    }

    func testDeleteAllDataEndsAtLogin() {
        let app = launchApp(reset: true)
        openSampleNotesRepo(in: app)
        openSettings(in: app)
        openDeleteAllData(in: app)

        let wrong = "wrong passphrase"
        typeNewPassphrase(passphraseField(in: app), wrong, in: app)
        revealInSettings(app.buttons["delete-all-data-confirm"], within: "delete-all-data-screen", in: app).tap()
        waitFor(app.element("delete-all-data-error"), timeout: 60)

        typeNewPassphrase(passphraseField(in: app), Fixture.passphrase, replacing: wrong.count, in: app)
        revealInSettings(app.buttons["delete-all-data-confirm"], within: "delete-all-data-screen", in: app).tap()
        waitFor(app.element("login-notice"), timeout: 120)
        assertNativeStorageOpenPreselected(in: app)
    }

    func testNotesRepoGoneRemovesFromDevice() {
        let app = launchApp(reset: true)
        openSampleNotesRepo(in: app)

        useTestingMenu("testing-delete-notes-repo", in: app)
        waitFor(app.element("notes-repo-gone-screen"), timeout: 30)
        XCTAssertTrue(app.buttons["notes-repo-gone-export-button"].exists, "The gone screen offers an export")
        tapRevealed(app.buttons["notes-repo-gone-remove-button"], in: app)

        waitFor(loginScreen(in: app), timeout: 30)
        XCTAssertFalse(app.element("login-notice").exists, "Removing from this device shows no notice")
        assertNativeStorageOpenPreselected(in: app)
    }

    private func openSampleNotesRepo(in app: XCUIApplication) {
        openNotesRepo(Fixture.notesRepoId, passphrase: Fixture.passphrase, in: app)
        waitFor(app.element("notes-tree"), timeout: 60)
    }

    /// A tap while the form still scrolls only stops it, so the row is tapped again once settled.
    private func openDeleteAllData(in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        let button = revealInSettings(
            app.buttons["settings-delete-all-data-button"], in: app, file: file, line: line)
        waitUntil(button, NSPredicate(format: "enabled == true"), file: file, line: line)
        let screen = app.element("delete-all-data-screen")
        for _ in 0..<3 where !screen.exists && button.exists {
            waitUntilSettled(button, file: file, line: line)
            button.tap()
            if appears(screen, within: 10) { break }
        }
        waitFor(screen, timeout: 30, file: file, line: line)
    }

    private func passphraseField(in app: XCUIApplication) -> XCUIElement {
        revealInSettings(
            app.secureTextFields["delete-all-data-passphrase"], within: "delete-all-data-screen", in: app)
    }

    /// The login screen preselects the storage of the session that just ended, read again as it ended.
    private func assertNativeStorageOpenPreselected(
        in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
    ) {
        let provider = app.segmentedControls["login-provider-picker"].buttons["Native storage"]
        let mode = app.segmentedControls["login-notes-repo-mode-picker"].buttons["Open a notes repo"]
        waitFor(provider, file: file, line: line)
        XCTAssertTrue(
            poll(timeout: 10) { provider.isSelected }, "Native storage is preselected", file: file, line: line)
        waitFor(mode, file: file, line: line)
        XCTAssertTrue(
            poll(timeout: 10) { mode.isSelected }, "Open a notes repo is preselected", file: file, line: line)
    }
}
