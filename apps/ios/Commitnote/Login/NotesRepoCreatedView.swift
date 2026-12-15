import SwiftUI
import UIKit

struct NotesRepoCreatedView: View {
    let state: LoginFlowState
    let notesRepoId: String
    @State private var copied = false
    @State private var continuing = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(notesRepoId)
                        .font(.system(.body, design: .monospaced))
                        .textSelection(.enabled)
                        .accessibilityIdentifier("notes-repo-created-id")
                    Button("Copy", systemImage: "doc.on.doc") { copy() }
                        .accessibilityIdentifier("notes-repo-copy-button")
                } header: {
                    Text("Notes repo ID")
                } footer: {
                    if copied {
                        Text("Copied.")
                    }
                }

                Section {
                    Label(
                        "Keep this ID and your passphrase somewhere safe, such as a password manager. You need both to open your notes on another device. Keep the ID private. If you lose the ID or the passphrase, your notes cannot be recovered.",
                        systemImage: "exclamationmark.triangle"
                    )
                    .foregroundStyle(.orange)
                }

                Section {
                    if continuing {
                        ProgressStatus(text: state.model.loadingStep ?? "")
                    }
                    Button("Continue") {
                        continuing = true
                        Task { await state.model.finishNotesRepoCreation() }
                    }
                    .disabled(continuing)
                    .accessibilityIdentifier("notes-repo-continue-button")
                }
            }
            .navigationTitle("Your notes repo ID")
            .navigationBarTitleDisplayMode(.inline)
        }
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }

    private func copy() {
        UIPasteboard.general.setObjects([notesRepoId as NSString], localOnly: true, expirationDate: nil)
        copied = true
    }
}
