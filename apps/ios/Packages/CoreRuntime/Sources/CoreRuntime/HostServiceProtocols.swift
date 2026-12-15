import Foundation
import ImageIO
import NativeCoreAPI
import Synchronization

public struct RememberedSessionMaterial: Codable, Equatable, Sendable {
    public enum Coordinates: Codable, Equatable, Sendable {
        case repository(provider: ProviderId, owner: String, repo: String)
        case notesRepo(notesRepoId: String)

        public var provider: ProviderId {
            switch self {
            case .repository(let provider, _, _): provider
            case .notesRepo: .native
            }
        }

        // Sessions saved before the provider rename stored the provider under `forge`.
        private enum CodingKeys: String, CodingKey {
            case provider, owner, repo, notesRepoId
            case legacyProvider = "forge"
        }

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            let provider =
                try container.decodeIfPresent(ProviderId.self, forKey: .provider)
                ?? container.decode(ProviderId.self, forKey: .legacyProvider)
            switch provider {
            case .native:
                self = .notesRepo(
                    notesRepoId: try container.decode(String.self, forKey: .notesRepoId))
            case .github, .gitlab:
                self = .repository(
                    provider: provider,
                    owner: try container.decode(String.self, forKey: .owner),
                    repo: try container.decode(String.self, forKey: .repo))
            }
        }

        public func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(provider, forKey: .provider)
            switch self {
            case .repository(_, let owner, let repo):
                try container.encode(owner, forKey: .owner)
                try container.encode(repo, forKey: .repo)
            case .notesRepo(let notesRepoId):
                try container.encode(notesRepoId, forKey: .notesRepoId)
            }
        }
    }

    public struct Keys: Codable, Equatable, Sendable {
        public var contentKey: Data
        public var nameKey: Data
        public var nameIvKey: Data
        public var keyCheckKey: Data
        public var authKey: Data?

        public init(
            contentKey: Data, nameKey: Data, nameIvKey: Data, keyCheckKey: Data,
            authKey: Data? = nil
        ) {
            self.contentKey = contentKey
            self.nameKey = nameKey
            self.nameIvKey = nameIvKey
            self.keyCheckKey = keyCheckKey
            self.authKey = authKey
        }
    }

    /// Nil exactly for a notes repo session.
    public var repoUrl: String?
    public var coordinates: Coordinates
    public var accessToken: String
    public var keys: Keys

    public init(repoUrl: String?, coordinates: Coordinates, accessToken: String, keys: Keys) {
        self.repoUrl = repoUrl
        self.coordinates = coordinates
        self.accessToken = accessToken
        self.keys = keys
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        repoUrl = try container.decodeIfPresent(String.self, forKey: .repoUrl)
        coordinates = try container.decode(Coordinates.self, forKey: .coordinates)
        accessToken = try container.decode(String.self, forKey: .accessToken)
        keys = try container.decode(Keys.self, forKey: .keys)
        guard isConsistent else {
            throw DecodingError.dataCorruptedError(
                forKey: .repoUrl, in: container,
                debugDescription: "The repository URL does not match the coordinates")
        }
    }

    /// A forge session has a repository URL and a notes repo session has none.
    public var isConsistent: Bool {
        switch coordinates {
        case .repository: repoUrl != nil
        case .notesRepo: repoUrl == nil
        }
    }
}

public protocol RememberedSessionStorage: Sendable {
    func save(_ record: RememberedSessionMaterial) throws
    func load() throws -> RememberedSessionMaterial?
    func clear() throws
}

public struct BlobCacheEntry: Equatable, Sendable {
    public var bytes: Data
    public var text: Bool
    public var lastUsedAt: Double

    public init(bytes: Data, text: Bool, lastUsedAt: Double) {
        self.bytes = bytes
        self.text = text
        self.lastUsedAt = lastUsedAt
    }
}

public struct BlobCacheListing: Equatable, Sendable {
    public var blobSha: String
    public var size: Int
    public var lastUsedAt: Double

    public init(blobSha: String, size: Int, lastUsedAt: Double) {
        self.blobSha = blobSha
        self.size = size
        self.lastUsedAt = lastUsedAt
    }
}

public protocol BlobCacheStorage: Sendable {
    func get(repoKey: String, blobSha: String) throws -> BlobCacheEntry?
    func put(repoKey: String, blobSha: String, entry: BlobCacheEntry) throws
    func touch(repoKey: String, blobSha: String, lastUsedAt: Double) throws
    func delete(repoKey: String, blobSha: String) throws
    func list(repoKey: String) throws -> [BlobCacheListing]
    func listRepos() throws -> [String]
    func deleteRepo(repoKey: String) throws
    func flush() throws
}

public protocol DeviceSettingsStorage: Sendable {
    func getItem(_ key: String) -> String?
    func setItem(_ key: String, _ value: String)
    func removeItem(_ key: String)
}

public struct HostHTTPRequest: Equatable, Sendable {
    public var method: String
    public var url: URL
    public var headers: [String: String]
    public var body: Data?

    public init(method: String, url: URL, headers: [String: String], body: Data?) {
        self.method = method
        self.url = url
        self.headers = headers
        self.body = body
    }
}

public struct HostHTTPResponse: Equatable, Sendable {
    public var status: Int
    public var headers: [String: String]
    public var body: Data

    public init(status: Int, headers: [String: String], body: Data) {
        self.status = status
        self.headers = headers
        self.body = body
    }
}

/// Throws only on transport failure; every HTTP status is a response.
public protocol HTTPClient: Sendable {
    func send(_ request: HostHTTPRequest) async throws -> HostHTTPResponse
}

/// Holds the undecoded source and its upright size; pixels are decoded only when encoding.
public struct DecodedImage: @unchecked Sendable {
    public let source: CGImageSource
    public let width: Int
    public let height: Int

    public init(source: CGImageSource, width: Int, height: Int) {
        self.source = source
        self.width = width
        self.height = height
    }
}

public protocol ImageCodecService: Sendable {
    func decode(_ data: Data) throws -> DecodedImage
    /// `quality` is 0…1.
    func encodeWebP(_ image: DecodedImage, width: Int, height: Int, quality: Double) throws -> Data
}

public final class InMemoryRememberedSessionStorage: RememberedSessionStorage {
    private let record: Mutex<RememberedSessionMaterial?>

    public init(_ record: RememberedSessionMaterial? = nil) {
        self.record = Mutex(record)
    }

    public func save(_ record: RememberedSessionMaterial) {
        self.record.withLock { $0 = record }
    }

    public func load() -> RememberedSessionMaterial? {
        record.withLock { $0 }
    }

    public func clear() {
        record.withLock { $0 = nil }
    }
}

public final class InMemoryBlobCacheStorage: BlobCacheStorage {
    private let repos = Mutex<[String: [String: BlobCacheEntry]]>([:])

    public init() {}

    public func get(repoKey: String, blobSha: String) -> BlobCacheEntry? {
        repos.withLock { $0[repoKey]?[blobSha] }
    }

    public func put(repoKey: String, blobSha: String, entry: BlobCacheEntry) {
        repos.withLock { $0[repoKey, default: [:]][blobSha] = entry }
    }

    public func touch(repoKey: String, blobSha: String, lastUsedAt: Double) {
        repos.withLock { $0[repoKey]?[blobSha]?.lastUsedAt = lastUsedAt }
    }

    public func delete(repoKey: String, blobSha: String) {
        repos.withLock { _ = $0[repoKey]?.removeValue(forKey: blobSha) }
    }

    public func list(repoKey: String) -> [BlobCacheListing] {
        repos.withLock { repos in
            (repos[repoKey] ?? [:])
                .map { BlobCacheListing(blobSha: $0.key, size: $0.value.bytes.count, lastUsedAt: $0.value.lastUsedAt) }
                .sorted { $0.blobSha < $1.blobSha }
        }
    }

    public func listRepos() -> [String] {
        repos.withLock { $0.keys.sorted() }
    }

    public func deleteRepo(repoKey: String) {
        repos.withLock { _ = $0.removeValue(forKey: repoKey) }
    }

    public func flush() {}
}

public final class InMemoryDeviceSettingsStorage: DeviceSettingsStorage {
    private let items: Mutex<[String: String]>

    public init(_ items: [String: String] = [:]) {
        self.items = Mutex(items)
    }

    public func getItem(_ key: String) -> String? {
        items.withLock { $0[key] }
    }

    public func setItem(_ key: String, _ value: String) {
        items.withLock { $0[key] = value }
    }

    public func removeItem(_ key: String) {
        items.withLock { _ = $0.removeValue(forKey: key) }
    }
}

public enum InMemoryHTTPClientError: Error, Equatable, Sendable {
    case notConfigured
}

public struct InMemoryHTTPClient: HTTPClient {
    private let respond: @Sendable (HostHTTPRequest) throws -> HostHTTPResponse

    public init(
        respond: @escaping @Sendable (HostHTTPRequest) throws -> HostHTTPResponse = { _ in
            throw InMemoryHTTPClientError.notConfigured
        }
    ) {
        self.respond = respond
    }

    public init(stub response: HostHTTPResponse) {
        self.respond = { _ in response }
    }

    public func send(_ request: HostHTTPRequest) async throws -> HostHTTPResponse {
        try respond(request)
    }
}
