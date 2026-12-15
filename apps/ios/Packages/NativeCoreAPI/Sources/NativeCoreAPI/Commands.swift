public enum NativeCoreAPIVersion {
    public static let current = 17
}

public protocol NativeCoreCommand: Encodable, Sendable {
    associatedtype Result: Decodable & Sendable
    static var name: String { get }
}

public struct ProvidersList: NativeCoreCommand {
    public static let name = "providers.list"
    public struct Result: Codable, Equatable, Sendable {
        public var providers: [ProviderView]
    }
    public init() {}
}

public struct LoginLastRepository: NativeCoreCommand {
    public static let name = "login.lastRepository"
    public struct Result: Codable, Equatable, Sendable {
        public var repoUrl: String?
        public var provider: ProviderId?

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            repoUrl = try container.decodeIfPresent(String.self, forKey: .repoUrl)
            provider = try container.decodeIfPresent(ProviderId.self, forKey: .provider)
        }

        private enum CodingKeys: String, CodingKey {
            case repoUrl, provider
        }

        public func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(repoUrl, forKey: .repoUrl)
            try container.encode(provider, forKey: .provider)
        }
    }
    public init() {}
}

public struct LoginListRepositories: NativeCoreCommand {
    public static let name = "login.listRepositories"
    public struct Result: Codable, Equatable, Sendable {
        public var repositories: [RepositoryListing]
    }
    public var provider: ProviderId
    public var accessToken: String
    public init(provider: ProviderId, accessToken: String) {
        self.provider = provider
        self.accessToken = accessToken
    }
}

public struct LoginInspectRepository: NativeCoreCommand {
    public static let name = "login.inspectRepository"
    public typealias Result = InspectionResult
    public var provider: ProviderId
    public var accessToken: String
    public var repositoryUrl: String
    public init(provider: ProviderId, accessToken: String, repositoryUrl: String) {
        self.provider = provider
        self.accessToken = accessToken
        self.repositoryUrl = repositoryUrl
    }
}

public struct LoginUnlock: NativeCoreCommand {
    public static let name = "login.unlock"
    public typealias Result = LoggedIn
    public var passphrase: String
    public init(passphrase: String) { self.passphrase = passphrase }
}

public struct LoginInitialize: NativeCoreCommand {
    public static let name = "login.initialize"
    public typealias Result = LoggedIn
    public var passphrase: String
    public init(passphrase: String) { self.passphrase = passphrase }
}

public struct LoginCreateNotesRepo: NativeCoreCommand {
    public static let name = "login.createNotesRepo"
    public struct Result: Codable, Equatable, Sendable {
        public var kind: String
        public var notesRepoId: String
    }
    public var provider: ProviderId
    public var passphrase: String
    public init(provider: ProviderId, passphrase: String) {
        self.provider = provider
        self.passphrase = passphrase
    }
}

public struct LoginOpenNotesRepo: NativeCoreCommand {
    public static let name = "login.openNotesRepo"
    public typealias Result = LoggedIn
    public var provider: ProviderId
    public var notesRepoId: String
    public var passphrase: String
    public init(provider: ProviderId, notesRepoId: String, passphrase: String) {
        self.provider = provider
        self.notesRepoId = notesRepoId
        self.passphrase = passphrase
    }
}

public struct PassphraseStrengthCheck: NativeCoreCommand {
    public static let name = "passphrase.strength"
    public typealias Result = PassphraseStrength
    public var passphrase: String
    public var repositoryLabel: String
    public init(passphrase: String, repositoryLabel: String) {
        self.passphrase = passphrase
        self.repositoryLabel = repositoryLabel
    }
}

public struct SessionResume: NativeCoreCommand {
    public static let name = "session.resume"
    public typealias Result = ResumeResult
    public var fromCache: Bool
    public init(fromCache: Bool) { self.fromCache = fromCache }
}

public struct SessionLogout: NativeCoreCommand {
    public static let name = "session.logout"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: LogoutOutcome
    }
    public var anyway: Bool
    public init(anyway: Bool) { self.anyway = anyway }
}

public struct SessionNotesRepoId: NativeCoreCommand {
    public static let name = "session.notesRepoId"
    public struct Result: Decodable, Equatable, Sendable {
        public var notesRepoId: String?
    }
    public init() {}
}

public struct SessionRemoveLocalData: NativeCoreCommand {
    public static let name = "session.removeLocalData"
    public typealias Result = Empty
    public init() {}
}

public struct DataDeletionFormCommand: NativeCoreCommand {
    public static let name = "dataDeletion.form"
    public struct Result: Decodable, Equatable, Sendable {
        public var form: DataDeletionForm
    }
    public init() {}
}

public struct DataDeletionStart: NativeCoreCommand {
    public static let name = "dataDeletion.start"
    public struct Result: Decodable, Equatable, Sendable {
        public var outcome: DataDeletionOutcome
    }
    public var passphrase: String
    public init(passphrase: String) { self.passphrase = passphrase }
}

public struct DataDeletionContinue: NativeCoreCommand {
    public static let name = "dataDeletion.continue"
    public struct Result: Decodable, Equatable, Sendable {
        public var outcome: DataDeletionOutcome
    }
    public init() {}
}

public struct DataDeletionCancel: NativeCoreCommand {
    public static let name = "dataDeletion.cancel"
    public typealias Result = Empty
    public init() {}
}

public struct TreeGet: NativeCoreCommand {
    public static let name = "tree.get"
    public struct Result: Codable, Equatable, Sendable {
        public var tree: [TreeNode]?

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            tree = try container.decodeIfPresent([TreeNode].self, forKey: .tree)
        }

        private enum CodingKeys: String, CodingKey {
            case tree
        }

        public func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(tree, forKey: .tree)
        }
    }
    public init() {}
}

public struct NoteOpen: NativeCoreCommand {
    public static let name = "note.open"
    public struct Result: Codable, Equatable, Sendable {
        public var note: OpenNote?

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            note = try container.decodeIfPresent(OpenNote.self, forKey: .note)
        }

        private enum CodingKeys: String, CodingKey {
            case note
        }

        public func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(note, forKey: .note)
        }
    }
    public var path: [String]?
    public init(path: [String]?) { self.path = path }

    private enum CodingKeys: String, CodingKey {
        case path
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(path, forKey: .path)
    }
}

public struct SyncRefresh: NativeCoreCommand {
    public static let name = "sync.refresh"
    public typealias Result = Empty
    public init() {}
}

public struct NoteEdit: NativeCoreCommand {
    public static let name = "note.edit"
    public typealias Result = Empty
    public var path: [String]
    public var text: String
    public init(path: [String], text: String) {
        self.path = path
        self.text = text
    }
}

public struct SyncFlush: NativeCoreCommand {
    public static let name = "sync.flush"
    public struct Result: Codable, Equatable, Sendable {
        public var result: FlushOutcome
    }
    public init() {}
}

public struct SyncRetry: NativeCoreCommand {
    public static let name = "sync.retry"
    public typealias Result = Empty
    public init() {}
}

public struct ConflictResolve: NativeCoreCommand {
    public static let name = "conflict.resolve"
    public typealias Result = Empty
    public var path: [String]
    public var resolution: ConflictResolution
    public init(path: [String], resolution: ConflictResolution) {
        self.path = path
        self.resolution = resolution
    }
}

public struct DraftStart: NativeCoreCommand {
    public static let name = "draft.start"
    public struct Result: Codable, Equatable, Sendable {
        public var draft: NoteDraft
    }
    public var parent: [String]
    public init(parent: [String]) { self.parent = parent }
}

public struct DraftCommitName: NativeCoreCommand {
    public static let name = "draft.commitName"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: NoteDraftOutcome
    }
    public var name: String
    public init(name: String) { self.name = name }
}

public struct DraftContent: NativeCoreCommand {
    public static let name = "draft.content"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: NoteDraftOutcome
    }
    public var name: String
    public var content: String
    public init(name: String, content: String) {
        self.name = name
        self.content = content
    }
}

public struct DraftLeave: NativeCoreCommand {
    public static let name = "draft.leave"
    public typealias Result = Empty
    public init() {}
}

public struct FolderCreate: NativeCoreCommand {
    public static let name = "folder.create"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: FolderCreateOutcome
    }
    public var parent: [String]
    public var name: String
    public init(parent: [String], name: String) {
        self.parent = parent
        self.name = name
    }
}

public struct ExportNotes: NativeCoreCommand {
    public static let name = "export.notes"
    public typealias Result = ExportedArchive
    public var includeImages: Bool
    public init(includeImages: Bool) { self.includeImages = includeImages }
}

public struct LifecycleSetVisible: NativeCoreCommand {
    public static let name = "lifecycle.setVisible"
    public typealias Result = Empty
    public var visible: Bool
    public init(visible: Bool) { self.visible = visible }
}

public struct LifecycleSetOnline: NativeCoreCommand {
    public static let name = "lifecycle.setOnline"
    public typealias Result = Empty
    public var online: Bool
    public init(online: Bool) { self.online = online }
}

public struct DeviceName: NativeCoreCommand {
    public static let name = "device.name"
    public struct Result: Codable, Equatable, Sendable {
        public var name: String
    }
    public init() {}
}

public struct NoticesDismiss: NativeCoreCommand {
    public static let name = "notices.dismiss"
    public typealias Result = Empty
    public var id: String
    public init(id: String) { self.id = id }
}

public struct NodeRename: NativeCoreCommand {
    public static let name = "node.rename"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: StructureOutcome
    }
    public var path: [String]
    public var name: String
    public init(path: [String], name: String) {
        self.path = path
        self.name = name
    }
}

public struct NodeMove: NativeCoreCommand {
    public static let name = "node.move"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: StructureOutcome
    }
    public var path: [String]
    public var parent: [String]
    public init(path: [String], parent: [String]) {
        self.path = path
        self.parent = parent
    }
}

public struct NodePlace: NativeCoreCommand {
    public static let name = "node.place"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: StructureOutcome
    }
    public var path: [String]
    public var parent: [String]
    public var before: String?
    public init(path: [String], parent: [String], before: String?) {
        self.path = path
        self.parent = parent
        self.before = before
    }

    private enum CodingKeys: String, CodingKey {
        case path, parent, before
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(path, forKey: .path)
        try container.encode(parent, forKey: .parent)
        try container.encode(before, forKey: .before)
    }
}

public struct NodeMoveSibling: NativeCoreCommand {
    public static let name = "node.moveSibling"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: SiblingMoveOutcome
    }
    public var path: [String]
    public var direction: SiblingDirection
    public init(path: [String], direction: SiblingDirection) {
        self.path = path
        self.direction = direction
    }
}

public struct NodeMoveTargets: NativeCoreCommand {
    public static let name = "node.moveTargets"
    public struct Result: Codable, Equatable, Sendable {
        public var targets: [MoveTargetView]
    }
    public var path: [String]
    public init(path: [String]) {
        self.path = path
    }
}

public struct NodeTrashPreview: NativeCoreCommand {
    public static let name = "node.trashPreview"
    public struct Result: Codable, Equatable, Sendable {
        public var preview: TrashPreview
    }
    public var path: [String]
    public init(path: [String]) {
        self.path = path
    }
}

public struct NodeTrash: NativeCoreCommand {
    public static let name = "node.trash"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: TrashOutcome
    }
    public var path: [String]
    public var shareCount: Int
    public init(path: [String], shareCount: Int) {
        self.path = path
        self.shareCount = shareCount
    }
}

public struct NodeSetColorTag: NativeCoreCommand {
    public static let name = "node.setColorTag"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: StructureOutcome
    }
    public var path: [String]
    public var tag: ColorTag?
    public init(path: [String], tag: ColorTag?) {
        self.path = path
        self.tag = tag
    }

    private enum CodingKeys: String, CodingKey {
        case path, tag
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(path, forKey: .path)
        try container.encode(tag, forKey: .tag)
    }
}

public struct NoticesPerform: NativeCoreCommand {
    public static let name = "notices.perform"
    public typealias Result = Empty
    public var id: String
    public init(id: String) {
        self.id = id
    }
}

public struct TrashRestoreTargets: NativeCoreCommand {
    public static let name = "trash.restoreTargets"
    public struct Result: Codable, Equatable, Sendable {
        public var targets: [MoveTargetView]
    }
    public var entryId: String
    public var subPath: [String]
    public init(entryId: String, subPath: [String]) {
        self.entryId = entryId
        self.subPath = subPath
    }
}

public struct TrashRestore: NativeCoreCommand {
    public static let name = "trash.restore"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: StructureOutcome
    }
    public var entryId: String
    public var subPath: [String]
    public var parent: [String]
    public init(entryId: String, subPath: [String], parent: [String]) {
        self.entryId = entryId
        self.subPath = subPath
        self.parent = parent
    }
}

public struct TrashDelete: NativeCoreCommand {
    public static let name = "trash.delete"
    public typealias Result = Empty
    public var entryId: String
    public init(entryId: String) {
        self.entryId = entryId
    }
}

public struct TrashEmpty: NativeCoreCommand {
    public static let name = "trash.empty"
    public typealias Result = Empty
    public init() {}
}

public struct TagsSetFilter: NativeCoreCommand {
    public static let name = "tags.setFilter"
    public typealias Result = Empty
    public var tag: ColorTag?
    public init(tag: ColorTag?) {
        self.tag = tag
    }

    private enum CodingKeys: String, CodingKey {
        case tag
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(tag, forKey: .tag)
    }
}

public struct SearchOpen: NativeCoreCommand {
    public static let name = "search.open"
    public typealias Result = Empty
    public init() {}
}

public struct SearchClose: NativeCoreCommand {
    public static let name = "search.close"
    public typealias Result = Empty
    public init() {}
}

public struct SearchQuery: NativeCoreCommand {
    public static let name = "search.query"
    public struct Result: Codable, Equatable, Sendable {
        public var results: SearchResults
    }
    public var query: String
    public init(query: String) {
        self.query = query
    }
}

public struct NoteRename: NativeCoreCommand {
    public static let name = "note.rename"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: NameCommitOutcome
    }
    public var path: [String]
    public var name: String
    public init(path: [String], name: String) {
        self.path = path
        self.name = name
    }
}

public struct NoteStats: NativeCoreCommand {
    public static let name = "note.stats"
    public typealias Result = NoteStatsResult
    public var path: [String]
    public init(path: [String]) {
        self.path = path
    }
}

public struct NoteDates: NativeCoreCommand {
    public static let name = "note.dates"
    public typealias Result = NoteDatesResult
    public var path: [String]
    public init(path: [String]) {
        self.path = path
    }
}

public struct ImageRead: NativeCoreCommand {
    public static let name = "image.read"
    public struct Result: Codable, Equatable, Sendable {
        public var image: ImagePayload?

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            image = try container.decodeIfPresent(ImagePayload.self, forKey: .image)
        }

        private enum CodingKeys: String, CodingKey {
            case image
        }

        public func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(image, forKey: .image)
        }
    }
    public var imageId: String
    public init(imageId: String) {
        self.imageId = imageId
    }
}

public struct ImageInsert: NativeCoreCommand {
    public static let name = "image.insert"
    public struct Result: Codable, Equatable, Sendable {
        public var references: [String]
    }
    public var inputs: [String]
    public init(inputs: [String]) {
        self.inputs = inputs
    }
}

public struct ImageClonePasted: NativeCoreCommand {
    public static let name = "image.clonePasted"
    public struct Result: Codable, Equatable, Sendable {
        public var text: String
    }
    public var path: [String]?
    public var current: String
    public var pasted: String
    public init(path: [String]?, current: String, pasted: String) {
        self.path = path
        self.current = current
        self.pasted = pasted
    }

    private enum CodingKeys: String, CodingKey {
        case path, current, pasted
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(path, forKey: .path)
        try container.encode(current, forKey: .current)
        try container.encode(pasted, forKey: .pasted)
    }
}

public struct HistoryOpen: NativeCoreCommand {
    public static let name = "history.open"
    public typealias Result = Empty
    public var path: [String]
    public init(path: [String]) {
        self.path = path
    }
}

public struct HistoryClose: NativeCoreCommand {
    public static let name = "history.close"
    public typealias Result = Empty
    public init() {}
}

public struct HistoryLoadMore: NativeCoreCommand {
    public static let name = "history.loadMore"
    public typealias Result = Empty
    public init() {}
}

public struct HistoryRetry: NativeCoreCommand {
    public static let name = "history.retry"
    public typealias Result = Empty
    public init() {}
}

public struct HistoryPreview: NativeCoreCommand {
    public static let name = "history.preview"
    public struct Result: Codable, Equatable, Sendable {
        public var preview: VersionPreview
    }
    public var sha: String
    public var restoreTitle: Bool
    public init(sha: String, restoreTitle: Bool) {
        self.sha = sha
        self.restoreTitle = restoreTitle
    }
}

public struct HistoryRestore: NativeCoreCommand {
    public static let name = "history.restore"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: HistoryRestoreOutcome
    }
    public var sha: String
    public var restoreTitle: Bool
    public init(sha: String, restoreTitle: Bool) {
        self.sha = sha
        self.restoreTitle = restoreTitle
    }
}

public struct ShareForm: NativeCoreCommand {
    public static let name = "share.form"
    public struct Result: Codable, Equatable, Sendable {
        public var title: String
    }
    public var path: [String]
    public init(path: [String]) {
        self.path = path
    }
}

public struct ShareCreate: NativeCoreCommand {
    public static let name = "share.create"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: ShareCreateOutcome
    }
    public var path: [String]
    public var password: String
    public var label: String
    public var autoUpdate: Bool
    public init(path: [String], password: String, label: String, autoUpdate: Bool) {
        self.path = path
        self.password = password
        self.label = label
        self.autoUpdate = autoUpdate
    }
}

public struct ShareUpdate: NativeCoreCommand {
    public static let name = "share.update"
    public typealias Result = Empty
    public var id: String
    public init(id: String) {
        self.id = id
    }
}

public struct ShareSetAutoUpdate: NativeCoreCommand {
    public static let name = "share.setAutoUpdate"
    public typealias Result = Empty
    public var id: String
    public var autoUpdate: Bool
    public init(id: String, autoUpdate: Bool) {
        self.id = id
        self.autoUpdate = autoUpdate
    }
}

public struct ShareRename: NativeCoreCommand {
    public static let name = "share.rename"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: ShareRenameOutcome
    }
    public var id: String
    public var label: String
    public init(id: String, label: String) {
        self.id = id
        self.label = label
    }
}

public struct ShareRevoke: NativeCoreCommand {
    public static let name = "share.revoke"
    public typealias Result = Empty
    public var id: String
    public init(id: String) {
        self.id = id
    }
}

public struct ShareSharedVersion: NativeCoreCommand {
    public static let name = "share.sharedVersion"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: SharedVersionOutcome
    }
    public var id: String
    public init(id: String) {
        self.id = id
    }
}

public struct LastViewLoad: NativeCoreCommand {
    public static let name = "lastView.load"
    public struct Result: Codable, Equatable, Sendable {
        public var view: LastView?

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            view = try container.decodeIfPresent(LastView.self, forKey: .view)
        }

        private enum CodingKeys: String, CodingKey {
            case view
        }

        public func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(view, forKey: .view)
        }
    }
    public init() {}
}

public struct LastViewSave: NativeCoreCommand {
    public static let name = "lastView.save"
    public typealias Result = Empty
    public var note: [String]?
    public var folders: [[String]]
    public init(note: [String]?, folders: [[String]]) {
        self.note = note
        self.folders = folders
    }

    private enum CodingKeys: String, CodingKey {
        case note, folders
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(note, forKey: .note)
        try container.encode(folders, forKey: .folders)
    }
}

public struct EarlyDraftHandOff: NativeCoreCommand {
    public static let name = "earlyDraft.handOff"
    public struct Result: Codable, Equatable, Sendable {
        public var outcome: EarlyDraftOutcome
    }
    public var name: String
    public var body: String
    public var nameConfirmed: Bool
    public init(name: String, body: String, nameConfirmed: Bool) {
        self.name = name
        self.body = body
        self.nameConfirmed = nameConfirmed
    }
}

public enum NativeCoreCommands {
    public static let names: [String] = [
        ProvidersList.name,
        LoginLastRepository.name,
        LoginListRepositories.name,
        LoginInspectRepository.name,
        LoginUnlock.name,
        LoginInitialize.name,
        LoginCreateNotesRepo.name,
        LoginOpenNotesRepo.name,
        PassphraseStrengthCheck.name,
        SessionResume.name,
        SessionLogout.name,
        SessionNotesRepoId.name,
        SessionRemoveLocalData.name,
        DataDeletionFormCommand.name,
        DataDeletionStart.name,
        DataDeletionContinue.name,
        DataDeletionCancel.name,
        TreeGet.name,
        NoteOpen.name,
        SyncRefresh.name,
        NoteEdit.name,
        SyncFlush.name,
        SyncRetry.name,
        ConflictResolve.name,
        ExportNotes.name,
        DraftStart.name,
        DraftCommitName.name,
        DraftContent.name,
        DraftLeave.name,
        FolderCreate.name,
        LifecycleSetVisible.name,
        LifecycleSetOnline.name,
        DeviceName.name,
        NoticesDismiss.name,
        NoticesPerform.name,
        NodeRename.name,
        NodeMove.name,
        NodePlace.name,
        NodeMoveSibling.name,
        NodeMoveTargets.name,
        NodeTrashPreview.name,
        NodeTrash.name,
        NodeSetColorTag.name,
        TrashRestoreTargets.name,
        TrashRestore.name,
        TrashDelete.name,
        TrashEmpty.name,
        TagsSetFilter.name,
        SearchOpen.name,
        SearchClose.name,
        SearchQuery.name,
        NoteRename.name,
        NoteStats.name,
        NoteDates.name,
        ImageRead.name,
        ImageInsert.name,
        ImageClonePasted.name,
        HistoryOpen.name,
        HistoryClose.name,
        HistoryLoadMore.name,
        HistoryRetry.name,
        HistoryPreview.name,
        HistoryRestore.name,
        ShareForm.name,
        ShareCreate.name,
        ShareUpdate.name,
        ShareSetAutoUpdate.name,
        ShareRename.name,
        ShareRevoke.name,
        ShareSharedVersion.name,
        LastViewLoad.name,
        LastViewSave.name,
        EarlyDraftHandOff.name,
        LaunchDeliver.name,
        LaunchAttach.name,
        LaunchDetach.name,
        SettingsOpen.name,
        SettingsChange.name,
        SettingsSetScope.name,
        SettingsRetry.name,
        SettingsFlush.name,
        DeviceSetName.name,
        LastViewSetEnabled.name,
        AnalyticsVisit.name,
        PrintRender.name,
        ImportReadArchive.name,
        ImportPreview.name,
        ImportCommit.name,
        ImportCancel.name,
        ImportDropFiles.name,
        ImportEnableAtomic.name,
        ImportSaveWithoutAtomic.name,
        PassphraseChangeForm.name,
        PassphrasePrepareChange.name,
        PassphraseCommitChange.name,
        PassphraseSettle.name,
        PassphraseCancelChange.name,
        PassphraseEnableAtomic.name,
    ]
}

public struct LaunchDeliver: NativeCoreCommand {
    public static let name = "launch.deliver"
    public typealias Result = Empty
    public var action: LaunchAction
    public init(action: LaunchAction) { self.action = action }
}

public struct LaunchAttach: NativeCoreCommand {
    public static let name = "launch.attach"
    public typealias Result = Empty
    public var accepts: [LaunchAction]
    public init(accepts: [LaunchAction]) { self.accepts = accepts }
}

public struct LaunchDetach: NativeCoreCommand {
    public static let name = "launch.detach"
    public typealias Result = Empty
    public init() {}
}

public struct SettingsOpen: NativeCoreCommand {
    public static let name = "settings.open"
    public struct Result: Decodable, Equatable, Sendable {
        public var copy: SettingsCopy
        public var view: SettingsView
        public var save: SettingsSaveView
    }
    public init() {}
}

public struct SettingsChange: NativeCoreCommand {
    public static let name = "settings.change"
    public typealias Result = Empty
    public var key: SettingKeyView
    public var value: String
    public init(key: SettingKeyView, value: String) {
        self.key = key
        self.value = value
    }
}

public struct SettingsSetScope: NativeCoreCommand {
    public static let name = "settings.setScope"
    public typealias Result = Empty
    public var key: ScopedSettingKey
    public var scope: SettingScope
    public init(key: ScopedSettingKey, scope: SettingScope) {
        self.key = key
        self.scope = scope
    }
}

public struct SettingsRetry: NativeCoreCommand {
    public static let name = "settings.retry"
    public typealias Result = Empty
    public init() {}
}

public struct SettingsFlush: NativeCoreCommand {
    public static let name = "settings.flush"
    public typealias Result = Empty
    public init() {}
}

public struct DeviceSetName: NativeCoreCommand {
    public static let name = "device.setName"
    public struct Result: Decodable, Equatable, Sendable {
        public var name: String
    }
    public var name: String?
    public init(name: String?) { self.name = name }

    private enum CodingKeys: String, CodingKey {
        case name
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(name, forKey: .name)
    }
}

public struct LastViewSetEnabled: NativeCoreCommand {
    public static let name = "lastView.setEnabled"
    public typealias Result = Empty
    public var enabled: Bool
    public var view: LastView
    public init(enabled: Bool, view: LastView) {
        self.enabled = enabled
        self.view = view
    }
}

public struct AnalyticsVisit: NativeCoreCommand {
    public static let name = "analytics.visit"
    public struct Result: Decodable, Equatable, Sendable {
        public var url: String?
    }
    /// The device's screen width in points, or nil when the host can't tell.
    public var screenWidth: Int?
    public init(screenWidth: Int?) { self.screenWidth = screenWidth }

    private enum CodingKeys: String, CodingKey {
        case screenWidth
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(screenWidth, forKey: .screenWidth)
    }
}

public struct PrintRender: NativeCoreCommand {
    public static let name = "print.render"
    public struct Result: Decodable, Equatable, Sendable {
        public var html: String
    }
    public var name: String
    public var text: String
    public init(name: String, text: String) {
        self.name = name
        self.text = text
    }
}

public struct ImportReadArchive: NativeCoreCommand {
    public static let name = "import.readArchive"
    public typealias Result = ImportArchiveOutcome
    public var input: String
    public var fileName: String
    public init(input: String, fileName: String) {
        self.input = input
        self.fileName = fileName
    }
}

public struct ImportPreview: NativeCoreCommand {
    public static let name = "import.preview"
    public struct Result: Decodable, Equatable, Sendable {
        public var text: String?
    }
    public var destination: ImportDestinationView
    public init(destination: ImportDestinationView) { self.destination = destination }
}

public struct ImportCommit: NativeCoreCommand {
    public static let name = "import.commit"
    public struct Result: Decodable, Equatable, Sendable {
        public var outcome: ImportOutcomeView
    }
    public var destination: ImportDestinationView
    public var policy: ImportPolicy
    public init(destination: ImportDestinationView, policy: ImportPolicy) {
        self.destination = destination
        self.policy = policy
    }
}

public struct ImportCancel: NativeCoreCommand {
    public static let name = "import.cancel"
    public typealias Result = Empty
    public init() {}
}

public struct ImportDropFiles: NativeCoreCommand {
    public static let name = "import.dropFiles"
    public struct Result: Decodable, Equatable, Sendable {
        public var outcome: ImportOutcomeView
    }
    public var files: [ImportDroppedFile]
    public var parent: [String]?
    public var source: ImportDropSource
    public init(files: [ImportDroppedFile], parent: [String]?, source: ImportDropSource) {
        self.files = files
        self.parent = parent
        self.source = source
    }

    private enum CodingKeys: String, CodingKey {
        case files, parent, source
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(files, forKey: .files)
        try container.encode(parent, forKey: .parent)
        try container.encode(source, forKey: .source)
    }
}

public struct ImportEnableAtomic: NativeCoreCommand {
    public static let name = "import.enableAtomic"
    public struct Result: Decodable, Equatable, Sendable {
        public var error: String?
        public var outcome: ImportOutcomeView?
    }
    public init() {}
}

public struct ImportSaveWithoutAtomic: NativeCoreCommand {
    public static let name = "import.saveWithoutAtomic"
    public typealias Result = Empty
    public init() {}
}

public struct PassphraseChangeForm: NativeCoreCommand {
    public static let name = "passphrase.changeForm"
    public struct Result: Decodable, Equatable, Sendable {
        public var copy: PassphraseChangeCopy
        public var canRemoveHistory: Bool
        public var repositoryLabel: String
    }
    public init() {}
}

public struct PassphrasePrepareChange: NativeCoreCommand {
    public static let name = "passphrase.prepareChange"
    public struct Result: Decodable, Equatable, Sendable {
        public var outcome: PassphraseChangeOutcome
    }
    public var current: String
    public var next: String
    public var removeHistory: Bool
    public init(current: String, next: String, removeHistory: Bool) {
        self.current = current
        self.next = next
        self.removeHistory = removeHistory
    }
}

public struct PassphraseCommitChange: NativeCoreCommand {
    public static let name = "passphrase.commitChange"
    public struct Result: Decodable, Equatable, Sendable {
        public var outcome: PassphraseChangeOutcome
    }
    public init() {}
}

public struct PassphraseSettle: NativeCoreCommand {
    public static let name = "passphrase.settle"
    public struct Result: Decodable, Equatable, Sendable {
        public var outcome: PassphraseChangeOutcome
    }
    public init() {}
}

public struct PassphraseCancelChange: NativeCoreCommand {
    public static let name = "passphrase.cancelChange"
    public typealias Result = Empty
    public init() {}
}

public struct PassphraseEnableAtomic: NativeCoreCommand {
    public static let name = "passphrase.enableAtomic"
    public struct Result: Decodable, Equatable, Sendable {
        public var error: String?
    }
    public init() {}
}
