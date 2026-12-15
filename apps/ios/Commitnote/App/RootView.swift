import SwiftUI

struct RootView: View {
    let model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        content
            .modifier(ShortcutStatePublisher(model: model))
            .onChange(of: scenePhase, initial: true) { _, phase in
                model.scenePhaseChanged(phase)
                if phase == .active {
                    AppearanceApplier.apply(model.appearance)
                }
            }
            .onAppear { AppearanceApplier.apply(model.appearance) }
            .onChange(of: model.appearance) { _, appearance in
                AppearanceApplier.apply(appearance)
            }
            #if FAKE_CORE
            .preferredColorScheme(TestingAppearance.shared.scheme)
            .onAppear { TestingAppearance.shared.startListening() }
            #endif
    }

    @ViewBuilder
    private var content: some View {
        switch model.screen {
        case .starting, .loading(.inProgress):
            LoadingView(model: model, failure: nil)
        case .loading(.failed(let message, let canRetry)):
            LoadingView(model: model, failure: LoadingFailure(message: message, canRetry: canRetry))
        case .login(let entry):
            LoginFlowView(model: model, entry: entry)
        case .keyChanged(let info):
            KeyChangedView(model: model, info: info)
        case .notesRepoGone(let info):
            NotesRepoGoneView(model: model, info: info)
        case .notes:
            #if FAKE_CORE
            NotesRootView(model: model).modifier(TestingWidthOverride())
            #else
            NotesRootView(model: model)
            #endif
        case .fatal(let message):
            FatalView(message: message)
        }
    }
}

private struct KeyChangedView: View {
    let model: AppModel
    let info: KeyChangedInfo

    var body: some View {
        VStack(spacing: 16) {
            Text("Passphrase changed")
                .font(.title2.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text(info.message)
                .multilineTextAlignment(.center)
            Text(info.detail)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            StoppedSessionExport(model: model, label: info.exportLabel, identifierPrefix: "key-changed")
            Button("Log in again") {
                Task { await model.logInAgain() }
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("key-changed-log-in-again-button")
        }
        .padding()
        .frame(maxWidth: 480)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("key-changed-screen")
    }
}

private struct NotesRepoGoneView: View {
    let model: AppModel
    let info: NotesRepoGoneInfo

    var body: some View {
        VStack(spacing: 16) {
            Text(info.title)
                .font(.title2.weight(.semibold))
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text(info.message)
                .multilineTextAlignment(.center)
            StoppedSessionExport(model: model, label: info.exportLabel, identifierPrefix: "notes-repo-gone")
            Button(info.removeLabel, role: .destructive) {
                Task { await model.removeFromDevice() }
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("notes-repo-gone-remove-button")
        }
        .padding()
        .frame(maxWidth: 480)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("notes-repo-gone-screen")
    }
}

/// Exports what the device still holds once the session has stopped.
private struct StoppedSessionExport: View {
    let model: AppModel
    let label: String
    let identifierPrefix: String
    @State private var exportButtonFrame: CGRect?

    var body: some View {
        Button(model.exportState == .exporting ? "Exporting…" : label) {
            Task {
                if let url = await model.exportNotes() {
                    ShareSheet.present(url: url, sourceRect: exportButtonFrame)
                }
            }
        }
        .disabled(model.exportState == .exporting)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { exportButtonFrame = $0 }
        .accessibilityIdentifier("\(identifierPrefix)-export-button")
        if model.exportState == .failed {
            Text("Export failed. Try again.")
                .foregroundStyle(.red)
                .accessibilityIdentifier("\(identifierPrefix)-export-error")
        }
        if let notice = model.exportNotice {
            Text(notice)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("\(identifierPrefix)-export-notice")
        }
    }
}

private struct FatalView: View {
    let message: String

    var body: some View {
        VStack(spacing: 24) {
            Wordmark()
            Text(message)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("fatal-error")
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
