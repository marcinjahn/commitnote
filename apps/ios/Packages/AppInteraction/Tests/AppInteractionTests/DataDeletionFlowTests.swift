import AppInteraction
import NativeCoreAPI
import XCTest

final class DataDeletionFlowTests: XCTestCase {
    private let retry = DataDeletionOutcome.retry(
        message: "A share is left.", retryLabel: "Try again", cancelLabel: "Cancel")
    private let retryStage = DataDeletionFlow.Stage.retry(
        message: "A share is left.", retryLabel: "Try again", cancelLabel: "Cancel")

    private func started() -> DataDeletionFlow {
        var flow = DataDeletionFlow()
        XCTAssertTrue(flow.begin())
        return flow
    }

    func testStartsOnTheFormWithNothingSent() {
        let flow = DataDeletionFlow()
        XCTAssertEqual(flow.stage, .form)
        XCTAssertNil(flow.error)
        XCTAssertFalse(flow.submitted)
        XCTAssertFalse(flow.canContinue)
    }

    func testBeginWorksOnceAndMarksTheFormSubmitted() {
        var flow = started()
        XCTAssertEqual(flow.stage, .working)
        XCTAssertTrue(flow.isWorking)
        XCTAssertTrue(flow.submitted)
        XCTAssertFalse(flow.begin())
    }

    func testFailedReturnsToTheFormWithTheMessage() {
        var flow = started()
        XCTAssertNil(flow.finish(.failed(message: "Wrong passphrase.", clearPassphrase: true)))
        XCTAssertEqual(flow.stage, .form)
        XCTAssertEqual(flow.error, "Wrong passphrase.")
        XCTAssertTrue(flow.clearPassphraseRequested)
        flow.acknowledgeClearPassphrase()
        XCTAssertFalse(flow.clearPassphraseRequested)
    }

    func testFailedKeepsThePassphraseWhenNotAskedToClearIt() {
        var flow = started()
        _ = flow.finish(.failed(message: "Offline.", clearPassphrase: false))
        XCTAssertFalse(flow.clearPassphraseRequested)
    }

    func testRetryOffersToContinueAndClearsTheError() {
        var flow = started()
        flow.fail(message: "Earlier")
        XCTAssertTrue(flow.begin())
        XCTAssertNil(flow.finish(retry))
        XCTAssertEqual(flow.stage, retryStage)
        XCTAssertNil(flow.error)
        XCTAssertTrue(flow.canContinue)
    }

    func testConfirmAnywayOffersToContinue() {
        var flow = started()
        _ = flow.finish(
            .confirmAnyway(message: "Unreadable.", confirmLabel: "Anyway", cancelLabel: "Cancel"))
        XCTAssertEqual(
            flow.stage,
            .confirmAnyway(message: "Unreadable.", confirmLabel: "Anyway", cancelLabel: "Cancel"))
        XCTAssertTrue(flow.canContinue)
    }

    func testDeletedAndStoppedCloseTheConfirmation() {
        var deleted = started()
        XCTAssertEqual(deleted.finish(.deleted), .deleted)
        var stopped = started()
        XCTAssertEqual(stopped.finish(.stopped), .stopped)
    }

    func testAFailedRequestReturnsToTheStageItWasSentFrom() {
        var flow = started()
        _ = flow.finish(retry)
        XCTAssertTrue(flow.begin())
        flow.fail(message: "Something went wrong.")
        XCTAssertEqual(flow.stage, retryStage)
        XCTAssertEqual(flow.error, "Something went wrong.")
    }
}
