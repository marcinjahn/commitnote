public struct DataDeletionConfirmationCopy: Codable, Equatable, Sendable {
    public var title: String
    public var body: [String]
    public var warning: String
    public var exportLabel: String
    public var passphrasePrompt: String
    public var passphraseLabel: String
    public var cancelLabel: String
    public var confirmLabel: String
    public var workingLabel: String
}

public struct DataDeletionMessageCopy: Codable, Equatable, Sendable {
    public var title: String
    public var body: [String]
    public var closeLabel: String
    public var logOutLabel: String
}

public enum DataDeletionForm: Codable, Equatable, Sendable {
    case byApp(DataDeletionConfirmationCopy)
    case byUser(DataDeletionMessageCopy)

    private enum CodingKeys: String, CodingKey {
        case kind, copy
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(String.self, forKey: .kind) {
        case "byApp":
            self = .byApp(try container.decode(DataDeletionConfirmationCopy.self, forKey: .copy))
        case "byUser":
            self = .byUser(try container.decode(DataDeletionMessageCopy.self, forKey: .copy))
        case let other:
            throw DecodingError.dataCorruptedError(
                forKey: .kind, in: container, debugDescription: "Unknown data deletion form \(other)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .byApp(let copy):
            try container.encode("byApp", forKey: .kind)
            try container.encode(copy, forKey: .copy)
        case .byUser(let copy):
            try container.encode("byUser", forKey: .kind)
            try container.encode(copy, forKey: .copy)
        }
    }
}

public enum DataDeletionOutcome: Codable, Equatable, Sendable {
    case deleted
    case failed(message: String, clearPassphrase: Bool)
    case retry(message: String, retryLabel: String, cancelLabel: String)
    case confirmAnyway(message: String, confirmLabel: String, cancelLabel: String)
    case stopped

    private enum CodingKeys: String, CodingKey {
        case kind, message, clearPassphrase, retryLabel, confirmLabel, cancelLabel
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(String.self, forKey: .kind) {
        case "deleted":
            self = .deleted
        case "failed":
            self = .failed(
                message: try container.decode(String.self, forKey: .message),
                clearPassphrase: try container.decode(Bool.self, forKey: .clearPassphrase))
        case "retry":
            self = .retry(
                message: try container.decode(String.self, forKey: .message),
                retryLabel: try container.decode(String.self, forKey: .retryLabel),
                cancelLabel: try container.decode(String.self, forKey: .cancelLabel))
        case "confirmAnyway":
            self = .confirmAnyway(
                message: try container.decode(String.self, forKey: .message),
                confirmLabel: try container.decode(String.self, forKey: .confirmLabel),
                cancelLabel: try container.decode(String.self, forKey: .cancelLabel))
        case "stopped":
            self = .stopped
        case let other:
            throw DecodingError.dataCorruptedError(
                forKey: .kind, in: container,
                debugDescription: "Unknown data deletion outcome \(other)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .deleted:
            try container.encode("deleted", forKey: .kind)
        case .failed(let message, let clearPassphrase):
            try container.encode("failed", forKey: .kind)
            try container.encode(message, forKey: .message)
            try container.encode(clearPassphrase, forKey: .clearPassphrase)
        case .retry(let message, let retryLabel, let cancelLabel):
            try container.encode("retry", forKey: .kind)
            try container.encode(message, forKey: .message)
            try container.encode(retryLabel, forKey: .retryLabel)
            try container.encode(cancelLabel, forKey: .cancelLabel)
        case .confirmAnyway(let message, let confirmLabel, let cancelLabel):
            try container.encode("confirmAnyway", forKey: .kind)
            try container.encode(message, forKey: .message)
            try container.encode(confirmLabel, forKey: .confirmLabel)
            try container.encode(cancelLabel, forKey: .cancelLabel)
        case .stopped:
            try container.encode("stopped", forKey: .kind)
        }
    }
}
