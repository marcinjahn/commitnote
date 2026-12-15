import AppInteraction
import NativeCoreAPI
import SwiftUI

struct NotesRepoStepView: View {
    let state: LoginFlowState
    @State private var notesRepoId = ""
    @State private var passphrase = ""
    @State private var repeated = ""
    @State private var strength: PassphraseStrength?
    @FocusState private var focus: Field?

    private enum Field {
        case notesRepoId, passphrase, repeated
    }

    var body: some View {
        Section("Notes repo") {
            Picker(
                "Notes repo",
                selection: Binding(get: { state.notesRepoMode }, set: { selectMode($0) })
            ) {
                Text("Create a notes repo").tag(NotesRepoMode.create)
                Text("Open a notes repo").tag(NotesRepoMode.open)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .disabled(submitting)
            .accessibilityIdentifier("login-notes-repo-mode-picker")
        }

        switch state.notesRepoMode {
        case .create:
            createFields
        case .open:
            openFields
        }

        if submitting {
            Section { ProgressStatus(text: state.model.loadingStep ?? "") }
        }

        if let error = state.notesRepoError {
            Section { LoginErrorText(message: error) }
        }

        Section {
            Button(state.notesRepoMode == .create ? "Create notes repo" : "Open notes repo") {
                Task { await submit() }
            }
            .disabled(!canSubmit)
            .accessibilityIdentifier("notes-repo-submit-button")
        }
    }

    @ViewBuilder
    private var createFields: some View {
        Section {
            Text(
                "Your notes are encrypted on this device with this passphrase. Nobody can reset it for you."
            )
        }

        Section {
            SecureField("Create passphrase", text: $passphrase)
                .textContentType(.newPassword)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.next)
                .focused($focus, equals: .passphrase)
                .disabled(submitting)
                .accessibilityIdentifier("notes-repo-passphrase-field")
                .onSubmit { focus = .repeated }
            if let strength, !passphrase.isEmpty {
                PassphraseStrengthView(strength: strength, identifier: "notes-repo-strength")
            }
        } header: {
            Text("Create passphrase")
        }
        .task(id: passphrase) { await updateStrength() }

        Section {
            SecureField("Repeat passphrase", text: $repeated)
                .textContentType(.newPassword)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .focused($focus, equals: .repeated)
                .disabled(submitting)
                .accessibilityIdentifier("notes-repo-repeat-field")
                .onSubmit { Task { await submit() } }
        } header: {
            Text("Repeat passphrase")
        }
    }

    @ViewBuilder
    private var openFields: some View {
        Section {
            TextField("Notes repo ID", text: $notesRepoId)
                .textContentType(.username)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.next)
                .focused($focus, equals: .notesRepoId)
                .disabled(submitting)
                .accessibilityIdentifier("notes-repo-id-field")
                .onSubmit { focus = .passphrase }
        } header: {
            Text("Notes repo ID")
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                Text("The ID shown when the notes repo was created.")
                if let error = state.notesRepoIdError {
                    LoginErrorText(message: error)
                }
            }
        }

        Section {
            SecureField("Passphrase", text: $passphrase)
                .textContentType(.password)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .focused($focus, equals: .passphrase)
                .disabled(submitting)
                .accessibilityIdentifier("notes-repo-passphrase-field")
                .onSubmit { Task { await submit() } }
        } header: {
            Text("Passphrase")
        } footer: {
            Text("You stay logged in on this device until you log out.")
        }
    }

    private var submitting: Bool { state.submittingNotesRepo }

    private var canSubmit: Bool {
        guard !submitting else { return false }
        switch state.notesRepoMode {
        case .create:
            return true
        case .open:
            return NotesRepoValidation.open(notesRepoId: notesRepoId, passphrase: passphrase) == nil
        }
    }

    private func selectMode(_ mode: NotesRepoMode) {
        guard mode != state.notesRepoMode else { return }
        state.notesRepoMode = mode
        passphrase = ""
        repeated = ""
        strength = nil
        state.clearNotesRepoErrors()
    }

    private func updateStrength() async {
        guard !passphrase.isEmpty else {
            strength = nil
            return
        }
        try? await Task.sleep(for: .milliseconds(150))
        guard !Task.isCancelled else { return }
        let result = try? await state.model.strength(passphrase: passphrase, repositoryLabel: "")
        guard !Task.isCancelled, let result else { return }
        strength = result
    }

    private func submit() async {
        guard !submitting else { return }
        switch state.notesRepoMode {
        case .create:
            await create()
        case .open:
            await open()
        }
    }

    private func create() async {
        if let message = NotesRepoValidation.create(passphrase: passphrase, repeated: repeated) {
            state.notesRepoError = message
            return
        }
        state.clearNotesRepoErrors()
        state.submittingNotesRepo = true
        defer { state.submittingNotesRepo = false }
        do {
            try await state.createNotesRepo(passphrase: passphrase)
        } catch {
            state.notesRepoError = LoginFlowState.message(for: error)
        }
    }

    private func open() async {
        if let message = NotesRepoValidation.open(notesRepoId: notesRepoId, passphrase: passphrase) {
            state.notesRepoError = message
            return
        }
        state.clearNotesRepoErrors()
        state.submittingNotesRepo = true
        defer { state.submittingNotesRepo = false }
        do {
            try await state.openNotesRepo(notesRepoId: notesRepoId, passphrase: passphrase)
        } catch let error as CoreError {
            switch error.kind {
            case CoreError.Kind.unknownNotesRepo:
                state.notesRepoIdError = error.message
                focus = .notesRepoId
            case CoreError.Kind.wrongPassphrase:
                state.notesRepoError = error.message
                passphrase = ""
                focus = .passphrase
            default:
                state.notesRepoError = error.message
            }
        } catch {
            state.notesRepoError = AppModel.genericErrorMessage
        }
    }
}
