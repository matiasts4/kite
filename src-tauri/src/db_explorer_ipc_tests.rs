use super::*;
use uuid::Uuid;

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-db-explorer-{label}-{}-{}",
            std::process::id(),
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn create_sample_sqlite(path: &Path) {
    let conn = Connection::open(path).expect("open sqlite");
    conn.execute_batch(
        "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, score REAL);
         INSERT INTO users (email, score) VALUES ('ada@kite.dev', 98.5), ('linus@kite.dev', 91.0);
         CREATE VIEW top_users AS SELECT email FROM users WHERE score > 95;",
    )
    .expect("seed sqlite");
}

#[test]
fn discovers_db_files_skips_ignored_dirs_and_redacts_postgres_secrets() {
    let tmp = TempDirGuard::new("discover");
    fs::create_dir_all(tmp.path.join("data")).unwrap();
    fs::create_dir_all(tmp.path.join("node_modules/pkg")).unwrap();
    create_sample_sqlite(&tmp.path.join("data/app.sqlite"));
    fs::write(tmp.path.join("node_modules/pkg/ignored.db"), b"noop").unwrap();
    fs::write(
        tmp.path.join(".env"),
        "DATABASE_URL=postgres://admin:super_secret_pw@db.internal:5432/prod_db?sslmode=require\n\
         POSTGRES_PASSWORD=never_expose_me\n",
    )
    .unwrap();

    let dto = db_explorer_discover_sync(tmp.path.to_string_lossy().as_ref())
        .expect("discovery should succeed");

    assert_eq!(dto.files.len(), 1);
    assert_eq!(dto.files[0].relative_path, "data/app.sqlite");
    assert_eq!(dto.files[0].engine, "sqlite");

    assert_eq!(dto.connection_hints.len(), 1);
    assert_eq!(dto.connection_hints[0].env_key, "DATABASE_URL");
    assert_eq!(
        dto.connection_hints[0].redacted_target,
        "db.internal:5432/prod_db"
    );
    let serialized = serde_json::to_string(&dto).unwrap();
    assert!(!serialized.contains("super_secret_pw"));
    assert!(!serialized.contains("never_expose_me"));
}

#[test]
fn blocks_path_traversal_outside_workspace() {
    let tmp = TempDirGuard::new("traversal");
    let ws = tmp.path.to_string_lossy().into_owned();
    assert!(db_explorer_sqlite_schema_sync(&ws, "../outside.db").is_err());
    assert!(db_explorer_sqlite_schema_sync(&ws, "/etc/passwd").is_err());
    assert!(db_explorer_sqlite_query_sync(&ws, "..\\escape.sqlite", "SELECT 1", true, None).is_err());
    assert!(validate_workspace_dir("\\\\attacker.example\\share\\ws").is_err());
    assert!(validate_workspace_dir("//attacker.example/share/ws").is_err());
}

#[test]
fn inspects_schema_and_runs_bounded_read_only_queries() {
    let tmp = TempDirGuard::new("schema-query");
    create_sample_sqlite(&tmp.path.join("app.db"));
    let ws = tmp.path.to_string_lossy().into_owned();

    let schema = db_explorer_sqlite_schema_sync(&ws, "app.db").expect("schema should load");
    assert_eq!(schema.tables.len(), 2);
    let users = schema.tables.iter().find(|t| t.name == "users").unwrap();
    assert_eq!(users.kind, "table");
    assert_eq!(users.row_count, 2);
    assert_eq!(users.columns.len(), 3);
    assert!(users.columns[0].is_primary_key);

    // Bounded SELECT with comment prefix works in read-only mode.
    let res = db_explorer_sqlite_query_sync(
        &ws,
        "app.db",
        "-- leading comment\nSELECT id, email FROM users ORDER BY id;",
        true,
        Some(1),
    )
    .expect("read-only select should succeed");
    assert_eq!(res.columns, vec!["id", "email"]);
    assert_eq!(res.rows.len(), 1);
    assert!(res.truncated);

    // Mutating statements and multi-statement chains are rejected in read-only mode.
    assert!(db_explorer_sqlite_query_sync(
        &ws,
        "app.db",
        "DELETE FROM users;",
        true,
        None
    )
    .is_err());
    assert!(db_explorer_sqlite_query_sync(
        &ws,
        "app.db",
        "SELECT 1; DROP TABLE users;",
        true,
        None
    )
    .is_err());
    assert!(db_explorer_sqlite_query_sync(
        &ws,
        "app.db",
        "PRAGMA writable_schema = ON",
        true,
        None
    )
    .is_err());

    // Explicit read_only = false allows single-statement DML.
    let upd = db_explorer_sqlite_query_sync(
        &ws,
        "app.db",
        "UPDATE users SET score = 100.0 WHERE id = 1",
        false,
        None,
    )
    .expect("write query should succeed when read_only is false");
    assert_eq!(upd.affected_rows, 1);
}
