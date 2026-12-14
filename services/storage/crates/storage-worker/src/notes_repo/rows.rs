use std::cell::Cell;

use serde::de::DeserializeOwned;
use worker::{Response, Result, SqlCursor, SqlStorage, SqlStorageValue};

const ROWS_WRITTEN_HEADER: &str = "Commitnote-Rows-Written";

/// SQL storage of one request that adds up the rows written by every statement it executes.
pub struct CountingSql {
    storage: SqlStorage,
    rows_written: Cell<usize>,
}

impl CountingSql {
    pub fn new(storage: SqlStorage) -> Self {
        Self {
            storage,
            rows_written: Cell::new(0),
        }
    }

    pub fn rows_written(&self) -> usize {
        self.rows_written.get()
    }

    /// Runs a statement to completion and returns the number of rows it wrote.
    pub fn execute(&self, query: &str, bindings: Vec<SqlStorageValue>) -> Result<usize> {
        let cursor = self.storage.exec(query, bindings)?;
        let drained = cursor.raw().try_for_each(|row| row.map(drop));
        let written = self.count(&cursor);
        drained.map(|()| written)
    }

    pub fn rows<T: DeserializeOwned>(
        &self,
        query: &str,
        bindings: Vec<SqlStorageValue>,
    ) -> Result<Vec<T>> {
        let cursor = self.storage.exec(query, bindings)?;
        let rows = cursor.to_array();
        self.count(&cursor);
        rows
    }

    pub fn first<T: DeserializeOwned>(
        &self,
        query: &str,
        bindings: Vec<SqlStorageValue>,
    ) -> Result<Option<T>> {
        Ok(self.rows(query, bindings)?.into_iter().next())
    }

    /// The columns of the first row as raw values, for columns that carry bytes.
    pub fn first_raw(
        &self,
        query: &str,
        bindings: Vec<SqlStorageValue>,
    ) -> Result<Option<Vec<SqlStorageValue>>> {
        let cursor = self.storage.exec(query, bindings)?;
        let row = cursor.raw().next().transpose();
        self.count(&cursor);
        row
    }

    fn count(&self, cursor: &SqlCursor) -> usize {
        let written = cursor.rows_written();
        self.rows_written.set(self.rows_written.get() + written);
        written
    }
}

/// Adds the rows-written header when the configuration asks for it.
pub fn report(response: &mut Response, sql: &CountingSql, enabled: bool) -> Result<()> {
    if enabled {
        response
            .headers_mut()
            .set(ROWS_WRITTEN_HEADER, &sql.rows_written().to_string())?;
    }
    Ok(())
}
