//! Zero-cost guard: the Wrangler configuration may only declare what the storage service needs on
//! the free plan (a Worker and two SQLite-backed Durable Object classes). Anything not allow-listed
//! here fails, so a billable binding or limit cannot slip in unnoticed.

use toml::{Table, Value};

const ALLOWED_TOP_LEVEL: &[&str] = &[
    "name",
    "main",
    "compatibility_date",
    "compatibility_flags",
    "workers_dev",
    "preview_urls",
    "routes",
    "build",
    "durable_objects",
    "migrations",
    "vars",
    "observability",
];
const ALLOWED_BUILD_KEYS: &[&str] = &["command", "cwd", "watch_dir"];
const ALLOWED_VARS: &[&str] = &[
    "NOTES_REPO_STORAGE_CAP_BYTES",
    "SHARE_MAX_IMAGES",
    "SHARE_MAX_BYTES",
    "MAX_REQUEST_BODY_BYTES",
    "ALLOWED_ORIGINS",
    "REPORT_ROWS_WRITTEN",
];
const DURABLE_OBJECT_BINDINGS: &[(&str, &str)] = &[("NOTES_REPO", "NotesRepo"), ("SHARE", "Share")];

fn check(config: &Table) -> Result<(), Vec<String>> {
    let mut violations = Vec::new();

    for key in config.keys() {
        if !ALLOWED_TOP_LEVEL.contains(&key.as_str()) {
            violations.push(format!("top-level key `{key}` is not allowed"));
        }
    }
    for key in ["workers_dev", "preview_urls"] {
        if config.get(key).and_then(Value::as_bool) != Some(false) {
            violations.push(format!("`{key}` must be present and false"));
        }
    }
    if let Some(routes) = config.get("routes") {
        check_routes(routes, &mut violations);
    }
    if let Some(build) = config.get("build") {
        check_build(build, &mut violations);
    }
    match config.get("durable_objects") {
        Some(durable_objects) => check_durable_objects(durable_objects, &mut violations),
        None => violations.push("`durable_objects` is missing".to_string()),
    }
    match config.get("migrations") {
        Some(migrations) => check_migrations(migrations, &mut violations),
        None => violations.push("`migrations` is missing".to_string()),
    }
    if let Some(vars) = config.get("vars") {
        check_vars(vars, &mut violations);
    }
    match config.get("observability") {
        Some(observability) => check_observability(observability, &mut violations),
        None => violations.push("`observability` is missing".to_string()),
    }

    if violations.is_empty() {
        Ok(())
    } else {
        Err(violations)
    }
}

fn check_routes(routes: &Value, violations: &mut Vec<String>) {
    let Some(routes) = routes.as_array() else {
        violations.push("`routes` must be an array".to_string());
        return;
    };
    for route in routes {
        let valid = route.as_table().is_some_and(|route| {
            route.len() == 2
                && route.get("pattern").is_some_and(Value::is_str)
                && route.get("custom_domain").and_then(Value::as_bool) == Some(true)
        });
        if !valid {
            violations.push(
                "every route must have exactly `pattern` (string) and `custom_domain = true`"
                    .to_string(),
            );
        }
    }
}

fn check_build(build: &Value, violations: &mut Vec<String>) {
    let Some(build) = build.as_table() else {
        violations.push("`build` must be a table".to_string());
        return;
    };
    for key in build.keys() {
        if !ALLOWED_BUILD_KEYS.contains(&key.as_str()) {
            violations.push(format!("`build.{key}` is not allowed"));
        }
    }
}

fn check_durable_objects(durable_objects: &Value, violations: &mut Vec<String>) {
    let Some(durable_objects) = durable_objects.as_table() else {
        violations.push("`durable_objects` must be a table".to_string());
        return;
    };
    for key in durable_objects.keys() {
        if key != "bindings" {
            violations.push(format!("`durable_objects.{key}` is not allowed"));
        }
    }
    let bindings = durable_objects.get("bindings").and_then(Value::as_array);
    let Some(bindings) = bindings else {
        violations.push("`durable_objects.bindings` must be an array".to_string());
        return;
    };
    let mut found: Vec<(&str, &str)> = Vec::new();
    for binding in bindings {
        let pair = binding.as_table().and_then(|binding| {
            let name = binding.get("name")?.as_str()?;
            let class_name = binding.get("class_name")?.as_str()?;
            (binding.len() == 2).then_some((name, class_name))
        });
        match pair {
            Some(pair) => found.push(pair),
            None => violations.push(
                "every Durable Object binding must have exactly `name` and `class_name`"
                    .to_string(),
            ),
        }
    }
    let mut expected = DURABLE_OBJECT_BINDINGS.to_vec();
    expected.sort_unstable();
    found.sort_unstable();
    if found != expected && bindings.len() == found.len() {
        violations.push(format!(
            "Durable Object bindings must be exactly {DURABLE_OBJECT_BINDINGS:?}, found {found:?}"
        ));
    }
}

fn check_migrations(migrations: &Value, violations: &mut Vec<String>) {
    let Some(migrations) = migrations.as_array() else {
        violations.push("`migrations` must be an array".to_string());
        return;
    };
    let mut classes: Vec<&str> = Vec::new();
    for migration in migrations {
        let Some(migration) = migration.as_table() else {
            violations.push("every migration must be a table".to_string());
            continue;
        };
        for key in migration.keys() {
            if key != "tag" && key != "new_sqlite_classes" {
                violations.push(format!("`migrations.{key}` is not allowed"));
            }
        }
        if let Some(new_sqlite_classes) = migration.get("new_sqlite_classes") {
            match new_sqlite_classes.as_array() {
                Some(names) => classes.extend(names.iter().filter_map(Value::as_str)),
                None => violations.push("`new_sqlite_classes` must be an array".to_string()),
            }
        }
    }
    classes.sort_unstable();
    if classes != ["NotesRepo", "Share"] {
        violations.push(format!(
            "migrations must create exactly the SQLite classes NotesRepo and Share, found {classes:?}"
        ));
    }
}

fn check_vars(vars: &Value, violations: &mut Vec<String>) {
    let Some(vars) = vars.as_table() else {
        violations.push("`vars` must be a table".to_string());
        return;
    };
    for (key, value) in vars {
        if !ALLOWED_VARS.contains(&key.as_str()) {
            violations.push(format!("`vars.{key}` is not allowed"));
        }
        if !value.is_str() {
            violations.push(format!("`vars.{key}` must be a string"));
        }
    }
}

fn check_observability(observability: &Value, violations: &mut Vec<String>) {
    let Some(observability) = observability.as_table() else {
        violations.push("`observability` must be a table".to_string());
        return;
    };
    for key in observability.keys() {
        if !["enabled", "logs", "traces"].contains(&key.as_str()) {
            violations.push(format!("`observability.{key}` is not allowed"));
        }
    }
    require_false(
        observability.get("enabled"),
        "observability.enabled",
        violations,
    );
    check_switches(
        observability.get("logs"),
        "observability.logs",
        &["enabled", "invocation_logs"],
        violations,
    );
    check_switches(
        observability.get("traces"),
        "observability.traces",
        &["enabled"],
        violations,
    );
}

fn check_switches(table: Option<&Value>, path: &str, keys: &[&str], violations: &mut Vec<String>) {
    let Some(table) = table.and_then(Value::as_table) else {
        violations.push(format!("`{path}` must be a table"));
        return;
    };
    for key in table.keys() {
        if !keys.contains(&key.as_str()) {
            violations.push(format!("`{path}.{key}` is not allowed"));
        }
    }
    for key in keys {
        require_false(table.get(*key), &format!("{path}.{key}"), violations);
    }
}

fn require_false(value: Option<&Value>, path: &str, violations: &mut Vec<String>) {
    if value.and_then(Value::as_bool) != Some(false) {
        violations.push(format!("`{path}` must be present and false"));
    }
}

const VALID: &str = r#"
name = "commitnote-storage"
main = "crates/storage-worker/build/index.js"
compatibility_date = "2026-12-01"
workers_dev = false
preview_urls = false
routes = [{ pattern = "api.commitnote.eu", custom_domain = true }]

[build]
command = "worker-build --release"
cwd = "crates/storage-worker"
watch_dir = ["crates/storage-worker/src"]

[[durable_objects.bindings]]
name = "NOTES_REPO"
class_name = "NotesRepo"

[[durable_objects.bindings]]
name = "SHARE"
class_name = "Share"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["NotesRepo", "Share"]

[vars]
SHARE_MAX_IMAGES = "20"

[observability]
enabled = false

[observability.logs]
enabled = false
invocation_logs = false

[observability.traces]
enabled = false
"#;

fn parse(source: &str) -> Table {
    source.parse().expect("test configuration is valid TOML")
}

fn assert_rejected(source: &str) {
    let result = check(&parse(source));
    assert!(
        result.is_err(),
        "configuration should be rejected:\n{source}"
    );
}

#[test]
fn the_deployment_configuration_is_zero_cost() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../wrangler.toml");
    let source = std::fs::read_to_string(path).expect("wrangler.toml is readable");
    if let Err(violations) = check(&parse(&source)) {
        panic!("wrangler.toml is not zero-cost:\n{}", violations.join("\n"));
    }
}

#[test]
fn the_valid_shape_is_accepted() {
    assert_eq!(check(&parse(VALID)), Ok(()));
}

#[test]
fn an_r2_bucket_is_rejected() {
    assert_rejected(&format!(
        "{VALID}\n[[r2_buckets]]\nbinding = \"BUCKET\"\nbucket_name = \"notes\"\n"
    ));
}

#[test]
fn a_kv_namespace_is_rejected() {
    assert_rejected(&format!(
        "{VALID}\n[[kv_namespaces]]\nbinding = \"CACHE\"\nid = \"0\"\n"
    ));
}

#[test]
fn a_limits_table_is_rejected() {
    assert_rejected(&format!("{VALID}\n[limits]\ncpu_ms = 50\n"));
}

#[test]
fn a_third_durable_object_binding_is_rejected() {
    assert_rejected(&format!(
        "{VALID}\n[[durable_objects.bindings]]\nname = \"EXTRA\"\nclass_name = \"Extra\"\n"
    ));
}

#[test]
fn a_non_sqlite_migration_is_rejected() {
    assert_rejected(&VALID.replace("new_sqlite_classes", "new_classes"));
}

#[test]
fn workers_dev_enabled_is_rejected() {
    assert_rejected(&VALID.replace("workers_dev = false", "workers_dev = true"));
}

#[test]
fn persisted_logs_are_rejected() {
    assert_rejected(&VALID.replacen(
        "[observability.logs]\nenabled = false",
        "[observability.logs]\nenabled = true",
        1,
    ));
}
