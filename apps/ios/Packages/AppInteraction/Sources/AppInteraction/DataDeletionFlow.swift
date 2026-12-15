import NativeCoreAPI

/// Where the delete all data confirmation stands between core requests; every text it shows comes
/// worded from the core.
public struct DataDeletionFlow: Equatable, Sendable {
    public enum Stage: Equatable, Sendable {
        case form
        case working
        case retry(message: String, retryLabel: String, cancelLabel: String)
        case confirmAnyway(message: String, confirmLabel: String, cancelLabel: String)
    }

    public enum Exit: Equatable, Sendable {
        /// The core ended the session; its `sessionEnded` event leads to the login screen.
        case deleted
        /// The session stopped; its `notesRepoGone` or `keyChanged` event decides the screen.
        case stopped
    }

    public private(set) var stage: Stage = .form
    public private(set) var error: String?
    public private(set) var clearPassphraseRequested = false
    /// Once a request was sent, leaving the confirmation tells the core to drop the deletion.
    public private(set) var submitted = false
    private var stageBeforeWork: Stage = .form

    public init() {}

    public var isWorking: Bool { stage == .working }

    public var canContinue: Bool {
        switch stage {
        case .retry, .confirmAnyway: true
        case .form, .working: false
        }
    }

    /// Returns false when a request already runs.
    public mutating func begin() -> Bool {
        guard !isWorking else { return false }
        stageBeforeWork = stage
        stage = .working
        error = nil
        submitted = true
        return true
    }

    /// Returns how the confirmation closes, or nil while it stays open.
    public mutating func finish(_ outcome: DataDeletionOutcome) -> Exit? {
        switch outcome {
        case .deleted:
            return .deleted
        case .stopped:
            return .stopped
        case .failed(let message, let clearPassphrase):
            stage = .form
            error = message
            clearPassphraseRequested = clearPassphrase
        case .retry(let message, let retryLabel, let cancelLabel):
            stage = .retry(message: message, retryLabel: retryLabel, cancelLabel: cancelLabel)
            error = nil
        case .confirmAnyway(let message, let confirmLabel, let cancelLabel):
            stage = .confirmAnyway(
                message: message, confirmLabel: confirmLabel, cancelLabel: cancelLabel)
            error = nil
        }
        return nil
    }

    /// A request that failed without an outcome returns to where it was sent from.
    public mutating func fail(message: String) {
        stage = stageBeforeWork
        error = message
    }

    public mutating func acknowledgeClearPassphrase() {
        clearPassphraseRequested = false
    }
}
