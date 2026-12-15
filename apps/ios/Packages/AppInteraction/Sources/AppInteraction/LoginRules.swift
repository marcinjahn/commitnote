import Foundation
import NativeCoreAPI

public struct LoginProviders: Equatable, Sendable {
    public let providers: [ProviderView]
    public let lastUsed: ProviderId?

    public init(providers: [ProviderView], lastUsed: ProviderId?) {
        self.providers = providers
        self.lastUsed = lastUsed
    }

    public var preferredProvider: ProviderId? {
        if let lastUsed, providers.contains(where: { $0.id == lastUsed }) { return lastUsed }
        return providers.first?.id
    }

    public var showsPicker: Bool { providers.count > 1 }

    public var pickerLabel: String {
        providers.contains { $0.loginMethod == .notesRepoId } ? "Storage" : "Git host"
    }

    public func usesNotesRepoId(_ id: ProviderId?) -> Bool {
        guard let id else { return false }
        return providers.first { $0.id == id }?.loginMethod == .notesRepoId
    }

    public var defaultNotesRepoMode: NotesRepoMode {
        NotesRepoMode.defaultMode(lastUsedUsesNotesRepoId: usesNotesRepoId(lastUsed))
    }
}

public enum NotesRepoMode: Equatable, Sendable {
    case create
    case open

    public static func defaultMode(lastUsedUsesNotesRepoId: Bool) -> NotesRepoMode {
        lastUsedUsesNotesRepoId ? .open : .create
    }
}

public enum NotesRepoValidation {
    public static func create(passphrase: String, repeated: String) -> String? {
        if isBlank(passphrase) { return "Create a passphrase." }
        if repeated != passphrase { return "Passphrases do not match." }
        return nil
    }

    public static func open(notesRepoId: String, passphrase: String) -> String? {
        if isBlank(notesRepoId) { return "Enter the notes repo ID." }
        if isBlank(passphrase) { return "Enter the passphrase." }
        return nil
    }

    public static func trimmedNotesRepoId(_ notesRepoId: String) -> String {
        notesRepoId.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func isBlank(_ value: String) -> Bool {
        value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

public enum LoginTagline {
    public static func text(for loginMethod: LoginMethodView?) -> String {
        loginMethod == .notesRepoId
            ? "Encrypted markdown notes that only you can read."
            : "Encrypted markdown notes in your own git repository."
    }
}
