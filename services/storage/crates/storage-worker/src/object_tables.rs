use std::cell::Cell;

use worker::Storage;

use crate::sql::CountingSql;

/// The tables of a Durable Object that stores nothing until it is created. Answering whether they
/// exist never writes, so requests to an object that was never created store nothing.
pub struct ObjectTables {
    marker_table: &'static str,
    statements: &'static [&'static str],
    known_to_exist: Cell<bool>,
}

impl ObjectTables {
    /// `marker_table` is the table whose presence marks the object as created; `statements` create
    /// every table and are safe to repeat.
    pub const fn new(marker_table: &'static str, statements: &'static [&'static str]) -> Self {
        Self {
            marker_table,
            statements,
            known_to_exist: Cell::new(false),
        }
    }

    /// Whether the object has ever been created. A positive answer is remembered.
    pub fn exists(&self, sql: &CountingSql) -> worker::Result<bool> {
        if !self.known_to_exist.get() {
            let found: Option<serde_json::Value> = sql.first(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                vec![self.marker_table.into()],
            )?;
            self.known_to_exist.set(found.is_some());
        }
        Ok(self.known_to_exist.get())
    }

    pub fn create(&self, sql: &CountingSql) -> worker::Result<()> {
        if !self.known_to_exist.get() {
            for statement in self.statements {
                sql.execute(statement, Vec::new())?;
            }
            self.known_to_exist.set(true);
        }
        Ok(())
    }

    /// Deleting all storage drops the tables too, so later requests find nothing until the object
    /// is created again.
    pub async fn delete_all(&self, storage: &Storage) -> worker::Result<()> {
        storage.delete_all().await?;
        self.known_to_exist.set(false);
        Ok(())
    }
}
