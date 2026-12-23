use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    env, fs,
    fs::OpenOptions,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{process::Command, time::timeout};

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub codex_path: String,
    pub agy_path: String,
}

impl Settings {
    pub fn validate(&self) -> Result<(), String> {
        for path in [&self.codex_path, &self.agy_path] {
            if path.is_empty() {
                continue;
            }
            if !Path::new(path).is_absolute() || !Path::new(path).is_file() {
                return Err(format!("Not an absolute executable file: {path}"));
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if fs::metadata(path)
                    .map_err(|error| error.to_string())?
                    .permissions()
                    .mode()
                    & 0o111
                    == 0
                {
                    return Err(format!("The runtime file is not executable: {path}"));
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyRecord {
    pub id: String,
    pub root: String,
    pub title: String,
    pub model: String,
    pub updated_at: u64,
    pub usage: Option<Value>,
    #[serde(default)]
    pub temporary: bool,
    #[serde(default)]
    pub review_only: bool,
}

impl AgyRecord {
    pub fn thread(&self) -> Value {
        json!({"id":format!("agy:{}",self.id),"cwd":self.root,"name":self.title,
            "modelProvider":"agy","model":self.model,"updatedAt":self.updated_at,"usage":self.usage})
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct AiState {
    settings: Settings,
    agy_sessions: HashMap<String, AgyRecord>,
}

pub struct AiStore {
    path: PathBuf,
}

impl AiStore {
    pub fn new(path: PathBuf) -> Arc<Self> {
        Arc::new(Self { path })
    }

    fn read(&self) -> Result<AiState, String> {
        match fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| error.to_string()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(AiState::default()),
            Err(error) => Err(error.to_string()),
        }
    }

    fn update<T>(
        &self,
        change: impl FnOnce(&mut AiState) -> Result<T, String>,
    ) -> Result<T, String> {
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.path.with_extension("lock"))
            .map_err(|error| error.to_string())?;
        lock.lock().map_err(|error| error.to_string())?;
        let mut state = self.read()?;
        let result = change(&mut state)?;
        let bytes = serde_json::to_vec(&state).map_err(|error| error.to_string())?;
        let temporary = self.path.with_extension("tmp");
        fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
        fs::rename(&temporary, &self.path).map_err(|error| error.to_string())?;
        Ok(result)
    }

    pub fn settings(&self) -> Result<Settings, String> {
        Ok(self.read()?.settings)
    }

    pub fn set_settings(&self, settings: Settings) -> Result<(), String> {
        self.update(|state| {
            state.settings = settings;
            Ok(())
        })
    }

    pub fn settings_info(&self) -> Result<Value, String> {
        let settings = self.settings()?;
        let codex = binary("codex", &settings.codex_path);
        let agy = binary("agy", &settings.agy_path);
        Ok(
            json!({"codexPath":settings.codex_path,"agyPath":settings.agy_path,
            "codexResolved":codex,"agyResolved":agy,"codexAvailable":codex.is_file(),"agyAvailable":agy.is_file()}),
        )
    }

    pub fn sessions(&self, root: &str) -> Result<Vec<AgyRecord>, String> {
        let mut sessions: Vec<_> = self
            .read()?
            .agy_sessions
            .into_values()
            .filter(|session| session.root == root && !session.temporary)
            .collect();
        sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
        Ok(sessions)
    }

    pub fn session(&self, root: &str, id: &str) -> Result<AgyRecord, String> {
        self.read()?
            .agy_sessions
            .remove(id)
            .filter(|session| session.root == root)
            .ok_or_else(|| "This AGY session is not associated with the current project.".into())
    }

    pub fn insert_session(&self, session: AgyRecord) -> Result<(), String> {
        self.update(|state| {
            if state.agy_sessions.contains_key(&session.id) {
                return Err("AGY returned an existing session ID.".into());
            }
            state.agy_sessions.insert(session.id.clone(), session);
            Ok(())
        })
    }

    pub fn forget_temporary(&self, root: &str, id: &str) -> Result<(), String> {
        self.update(|state| {
            let Some(record) = state.agy_sessions.get(id) else {
                return Ok(());
            };
            if record.root != root || !record.temporary {
                return Err("Only a temporary session in this project may be discarded.".into());
            }
            state.agy_sessions.remove(id);
            Ok(())
        })
    }

    pub fn reserve_session(&self, id: &str) -> Result<fs::File, String> {
        if id.is_empty()
            || id.len() >= 100
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err("Invalid AGY session ID.".into());
        }
        let directory = self.path.with_extension("sessions");
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join(format!("{id}.lock")))
            .map_err(|error| error.to_string())?;
        lock.try_lock().map_err(|error| format!("This AGY conversation is already open in another window, or its session lock is unavailable: {error}"))?;
        Ok(lock)
    }

    pub fn edit_session(
        &self,
        root: &str,
        id: &str,
        edit: impl FnOnce(&mut AgyRecord),
    ) -> Result<AgyRecord, String> {
        self.update(|state| {
            let session = state
                .agy_sessions
                .get_mut(id)
                .filter(|session| session.root == root)
                .ok_or("This AGY session is not associated with the current project.")?;
            edit(session);
            session.updated_at = now();
            Ok(session.clone())
        })
    }
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn runtime_path(bin: &Path) -> Result<std::ffi::OsString, String> {
    let mut paths = vec![bin.to_path_buf()];
    if let Some(home) = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        paths.push(PathBuf::from(home).join(".local/bin"));
    }
    paths.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    if let Some(path) = env::var_os("PATH") {
        paths.extend(env::split_paths(&path));
    }
    env::join_paths(paths).map_err(|error| error.to_string())
}

pub fn binary(runtime: &str, configured: &str) -> PathBuf {
    if !configured.is_empty() {
        return PathBuf::from(configured);
    }
    let variable = if runtime == "codex" {
        "MATH_WORKSPACE_CODEX_PATH"
    } else {
        "MATH_WORKSPACE_AGY_PATH"
    };
    if let Some(value) = env::var_os(variable).or_else(|| {
        (runtime == "codex")
            .then(|| env::var_os("CODEX_CLI_PATH"))
            .flatten()
    }) {
        return PathBuf::from(value);
    }
    let executable = if cfg!(windows) {
        format!("{runtime}.exe")
    } else {
        runtime.into()
    };
    if let Ok(paths) = runtime_path(Path::new("/usr/bin")) {
        for path in env::split_paths(&paths) {
            let candidate = path.join(&executable);
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from(executable)
}

pub async fn agy_catalog(store: &AiStore, bin: &Path, quota: bool) -> Result<Value, String> {
    let settings = store.settings()?;
    let executable = binary("agy", &settings.agy_path);
    let args = if quota {
        vec!["usage", "--json"]
    } else {
        vec!["models"]
    };
    let mut command = Command::new(executable);
    command
        .args(args)
        .current_dir(bin)
        .env("PATH", runtime_path(bin)?)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let output = timeout(Duration::from_secs(35), command.output())
        .await
        .map_err(|_| "AGY did not reply in time.")?
        .map_err(|error| format!("Could not run AGY: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "AGY exited with {}. Check its local login and configuration.",
            output.status
        ));
    }
    if output.stdout.len() > 1024 * 1024 {
        return Err("AGY response exceeded the supported size.".into());
    }
    if quota {
        let value: Value =
            serde_json::from_slice(&output.stdout).map_err(|error| error.to_string())?;
        if value.get("status").and_then(Value::as_str) != Some("SUCCESS") {
            return Err("AGY quota is unavailable; check its local login.".into());
        }
        return value
            .pointer("/command/data/groups")
            .filter(|groups| groups.is_array())
            .cloned()
            .ok_or_else(|| "AGY did not return quota groups.".into());
    }
    let rows: Vec<_> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let (id, label) = line.split_once('\t')?;
            if id.is_empty() || label.is_empty() {
                return None;
            }
            Some(json!({"id":id,"name":label}))
        })
        .collect();
    if rows.is_empty() {
        return Err("AGY did not return any available models.".into());
    }
    Ok(json!(rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_sessions_are_project_bound_and_exclusively_loaded() {
        let directory = env::temp_dir().join(format!(
            "math-workspace-ai-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).unwrap();
        let store = AiStore::new(directory.join("ai.json"));
        let record = AgyRecord {
            id: "session-a".into(),
            root: "/demo-a".into(),
            title: "Example".into(),
            model: "gemini-helium-low".into(),
            updated_at: now(),
            usage: None,
            temporary: false,
            review_only: false,
        };
        store.insert_session(record.clone()).unwrap();
        assert!(store.session("/demo-b", "session-a").is_err());
        assert!(store.sessions("/demo-b").unwrap().is_empty());
        assert!(store.insert_session(record).is_err());
        let lease = store.reserve_session("session-a").unwrap();
        assert!(store.reserve_session("session-a").is_err());
        drop(lease);
        drop(store.reserve_session("session-a").unwrap());
        assert!(store.reserve_session("../outside").is_err());
        let mut temporary = store.session("/demo-a", "session-a").unwrap();
        temporary.id = "temporary".into();
        temporary.temporary = true;
        store.insert_session(temporary).unwrap();
        assert_eq!(store.sessions("/demo-a").unwrap().len(), 1);
        assert!(store.forget_temporary("/demo-b", "temporary").is_err());
        assert!(store.forget_temporary("/demo-a", "session-a").is_err());
        store.forget_temporary("/demo-a", "temporary").unwrap();
        assert!(store.session("/demo-a", "temporary").is_err());
        fs::remove_dir_all(directory).unwrap();
    }
}
