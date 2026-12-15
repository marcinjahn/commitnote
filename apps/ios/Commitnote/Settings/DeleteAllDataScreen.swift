import AppInteraction
import NativeCoreAPI
import SwiftUI

struct DeleteAllDataScreen: View {
    let model: AppModel
    @State private var passphrase = ""
    @State private var exportButtonFrame: CGRect?
    @FocusState private var passphraseFocused: Bool

    var body: some View {
        Group {
            if let state = model.dataDeletion {
                content(state)
                    .navigationTitle(title(state.form))
                    .navigationBarTitleDisplayMode(.inline)
                    .navigationBarBackButtonHidden(state.flow.isWorking)
                    .interactiveDismissDisabled(state.flow.isWorking)
            } else {
                Color.clear
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("delete-all-data-screen")
        .onChange(of: model.dataDeletion?.flow.clearPassphraseRequested ?? false) { _, requested in
            if requested { clearPassphrase() }
        }
        .onDisappear {
            passphrase = ""
            Task { await model.dismissDeleteAllData() }
        }
    }

    private func title(_ form: DataDeletionForm) -> String {
        switch form {
        case .byApp(let copy): copy.title
        case .byUser(let copy): copy.title
        }
    }

    @ViewBuilder
    private func content(_ state: DataDeletionState) -> some View {
        switch state.form {
        case .byApp(let copy):
            confirmation(copy, flow: state.flow)
        case .byUser(let copy):
            messageView(copy)
        }
    }

    @ViewBuilder
    private func confirmation(
        _ copy: DataDeletionConfirmationCopy, flow: DataDeletionFlow
    ) -> some View {
        switch flow.stage {
        case .form:
            formView(copy, error: flow.error)
        case .working:
            workingView(copy.workingLabel)
        case .retry(let message, let retryLabel, let cancelLabel):
            offerView(
                message: message, error: flow.error, actionLabel: retryLabel, destructive: false,
                actionIdentifier: "delete-all-data-retry", cancelLabel: cancelLabel)
        case .confirmAnyway(let message, let confirmLabel, let cancelLabel):
            offerView(
                message: message, error: flow.error, actionLabel: confirmLabel, destructive: true,
                actionIdentifier: "delete-all-data-anyway", cancelLabel: cancelLabel)
        }
    }

    private func formView(_ copy: DataDeletionConfirmationCopy, error: String?) -> some View {
        Form {
            Section {
                paragraphs(copy.body)
            }
            Section {
                Label(copy.warning, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("delete-all-data-warning")
            }
            Section {
                exportButton(copy.exportLabel)
                if model.exportState == .failed, let failed = model.settingsCopy?.data.exportFailed {
                    Text(failed)
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("delete-all-data-export-error")
                }
            }
            Section {
                SecureField(copy.passphraseLabel, text: $passphrase)
                    .textContentType(.password)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .focused($passphraseFocused)
                    .onSubmit { Task { await submit() } }
                    .accessibilityIdentifier("delete-all-data-passphrase")
            } header: {
                Text(copy.passphrasePrompt)
                    .textCase(nil)
            }
            if let error {
                errorSection(error)
            }
            Section {
                Button(copy.confirmLabel, role: .destructive) { Task { await submit() } }
                    .disabled(passphrase.isEmpty)
                    .accessibilityIdentifier("delete-all-data-confirm")
                cancelButton(copy.cancelLabel)
            }
        }
    }

    private func exportButton(_ label: String) -> some View {
        Button(label) {
            Task {
                if let url = await model.exportArchive() {
                    ShareSheet.present(url: url, sourceRect: exportButtonFrame)
                }
            }
        }
        .disabled(model.exportState == .exporting)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: {
            exportButtonFrame = $0
        }
        .accessibilityIdentifier("delete-all-data-export")
    }

    private func workingView(_ label: String) -> some View {
        VStack(spacing: 16) {
            ProgressView()
            Text(label)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("delete-all-data-progress")
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func offerView(
        message: String, error: String?, actionLabel: String, destructive: Bool,
        actionIdentifier: String, cancelLabel: String
    ) -> some View {
        Form {
            Section {
                Text(message)
                    .accessibilityIdentifier("delete-all-data-message")
            }
            if let error {
                errorSection(error)
            }
            Section {
                Button(actionLabel, role: destructive ? ButtonRole.destructive : nil) {
                    Task { await model.continueDataDeletion() }
                }
                .accessibilityIdentifier(actionIdentifier)
                cancelButton(cancelLabel)
            }
        }
    }

    private func messageView(_ copy: DataDeletionMessageCopy) -> some View {
        Form {
            Section {
                paragraphs(copy.body)
            }
            Section {
                Button(copy.closeLabel) {
                    Task { await model.dismissDeleteAllData() }
                }
                .accessibilityIdentifier("delete-all-data-close")
                Button(copy.logOutLabel) {
                    Task { await model.logOutFromDataDeletion() }
                }
                .accessibilityIdentifier("delete-all-data-log-out")
            }
        }
    }

    private func paragraphs(_ texts: [String]) -> some View {
        ForEach(Array(texts.enumerated()), id: \.offset) { _, paragraph in
            Text(paragraph)
        }
    }

    private func errorSection(_ error: String) -> some View {
        Section {
            Text(error)
                .foregroundStyle(.red)
                .accessibilityIdentifier("delete-all-data-error")
        }
    }

    private func cancelButton(_ label: String) -> some View {
        Button(label, role: .cancel) {
            Task { await model.dismissDeleteAllData() }
        }
        .accessibilityIdentifier("delete-all-data-cancel")
    }

    private func submit() async {
        await model.startDataDeletion(passphrase: passphrase)
    }

    private func clearPassphrase() {
        passphrase = ""
        model.acknowledgeClearDataDeletionPassphrase()
        passphraseFocused = true
    }
}
