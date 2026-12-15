package io.github.marcinjahn.commitnote.datadeletion

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.marcinjahn.commitnote.core.api.DataDeletionMessageCopy
import io.github.marcinjahn.commitnote.ui.Heading

/** Tells that the data of this notes repo is deleted by its owner, not by the app. */
@Composable
fun DeleteAllDataMessageDialog(
    copy: DataDeletionMessageCopy,
    onClose: () -> Unit,
    onLogOut: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onClose,
        title = { Heading(copy.title, MaterialTheme.typography.headlineSmall) },
        text = {
            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier =
                    Modifier
                        .verticalScroll(rememberScrollState())
                        .testTag("delete-all-data-message"),
            ) {
                copy.body.forEach { Text(it) }
            }
        },
        confirmButton = {
            TextButton(onClick = onLogOut, modifier = Modifier.testTag("delete-all-data-log-out")) {
                Text(copy.logOutLabel)
            }
        },
        dismissButton = {
            TextButton(onClick = onClose, modifier = Modifier.testTag("delete-all-data-close")) {
                Text(copy.closeLabel)
            }
        },
    )
}
