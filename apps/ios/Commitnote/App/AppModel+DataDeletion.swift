import AppInteraction
import Foundation
import NativeCoreAPI

struct DataDeletionState: Equatable {
    var form: DataDeletionForm
    var flow = DataDeletionFlow()
}

extension AppModel {
    func openDeleteAllData() async {
        await leaveDraft()
        do {
            let form = try await send(DataDeletionFormCommand()).form
            dataDeletion = DataDeletionState(form: form)
            isDeleteAllDataPresented = true
        } catch {
            showError(error)
        }
    }

    func startDataDeletion(passphrase: String) async {
        guard let state = dataDeletion, case .byApp = state.form, state.flow.stage == .form,
            !passphrase.isEmpty
        else { return }
        await runDataDeletion {
            try await self.send(DataDeletionStart(passphrase: passphrase)).outcome
        }
    }

    func continueDataDeletion() async {
        guard let state = dataDeletion, state.flow.canContinue else { return }
        await runDataDeletion {
            try await self.send(DataDeletionContinue()).outcome
        }
    }

    func dismissDeleteAllData() async {
        guard let state = dataDeletion else {
            isDeleteAllDataPresented = false
            return
        }
        guard !state.flow.isWorking else { return }
        resetDataDeletionState()
        if state.flow.submitted {
            _ = try? await send(DataDeletionCancel())
        }
    }

    func logOutFromDataDeletion() async {
        resetDataDeletionState()
        isSettingsPresented = false
        await logOut()
    }

    func acknowledgeClearDataDeletionPassphrase() {
        dataDeletion?.flow.acknowledgeClearPassphrase()
    }

    func resetDataDeletionState() {
        dataDeletion = nil
        isDeleteAllDataPresented = false
    }

    private func runDataDeletion(_ operation: () async throws -> DataDeletionOutcome) async {
        guard dataDeletion?.flow.begin() == true else { return }
        let outcome: DataDeletionOutcome
        do {
            outcome = try await operation()
        } catch {
            haptics.play(.actionFinished(succeeded: false))
            dataDeletion?.flow.fail(message: Self.message(for: error))
            return
        }
        guard var state = dataDeletion else { return }
        let exit = state.flow.finish(outcome)
        dataDeletion = state
        switch exit {
        case .deleted?:
            haptics.play(.actionFinished(succeeded: true))
            resetDataDeletionState()
            isSettingsPresented = false
        case .stopped?:
            resetDataDeletionState()
        case nil:
            if case .failed = outcome {
                haptics.play(.actionFinished(succeeded: false))
            }
        }
    }
}
