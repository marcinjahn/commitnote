import SwiftUI

struct TokenStepView: View {
    @Bindable var state: LoginFlowState

    var body: some View {
        Form {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Wordmark()
                    Text(state.tagline)
                        .foregroundStyle(.secondary)
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                .padding(.vertical, 8)
            }

            if let notice = state.notice {
                Section {
                    Text(notice)
                        .accessibilityIdentifier("login-notice")
                }
            }

            if state.loginProviders.showsPicker {
                Section(state.loginProviders.pickerLabel) {
                    Picker(
                        state.loginProviders.pickerLabel,
                        selection: Binding(
                            get: { state.providerId }, set: { state.selectProvider($0) })
                    ) {
                        ForEach(state.model.providers, id: \.id) { provider in
                            Text(provider.name).tag(provider.id)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .disabled(state.listing || state.submittingNotesRepo)
                    .accessibilityIdentifier("login-provider-picker")
                }
            }

            if state.usesNotesRepoId {
                NotesRepoStepView(state: state)
            } else {
                tokenStep
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private var tokenStep: some View {
        Section {
            SecureField("Access token", text: $state.token)
                .textContentType(nil)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.continue)
                .disabled(state.listing)
                .accessibilityIdentifier("login-token-field")
                .onChange(of: state.token) { _, _ in state.tokenEdited() }
                .onSubmit { Task { await state.continueWithToken() } }
        } header: {
            Text("Access token")
        } footer: {
            hints
        }

        if let error = state.tokenError {
            Section {
                switch error {
                case .message(let message):
                    LoginErrorText(message: message)
                case .noRepositories:
                    VStack(alignment: .leading, spacing: 8) {
                        LoginErrorText(
                            message:
                                "This access token has no access to any repository. Edit it on \(state.providerName) and add your notes repository."
                        )
                        newRepositoryNote
                    }
                }
            }
        }

        Section {
            if state.listing {
                ProgressStatus(text: state.model.loadingStep ?? "Listing repositories…")
            }
            Button("Continue") {
                Task { await state.continueWithToken() }
            }
            .disabled(state.listing)
            .accessibilityIdentifier("login-continue-button")
        }
    }

    @ViewBuilder
    private var hints: some View {
        if let provider = state.provider, let login = state.accessTokenLogin {
            VStack(alignment: .leading, spacing: 8) {
                Text(login.accessTokenHint)
                if let url = URL(string: login.accessTokenCreationUrl) {
                    Link(destination: url) {
                        Text(
                            "Create a token on \(provider.name) with these settings filled in, then choose the repository there."
                        )
                        .multilineTextAlignment(.leading)
                    }
                    .accessibilityIdentifier("login-token-link")
                }
                newRepositoryNote
            }
        }
    }

    @ViewBuilder
    private var newRepositoryNote: some View {
        if let login = state.accessTokenLogin {
            Text(
                linkedText(
                    "No notes repo yet? Create an empty private repository first, then give the token access to it.",
                    link: "Create an empty private repository", url: login.repositoryCreationUrl))
        }
    }
}
