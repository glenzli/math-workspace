use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Lane {
    id: String,
    runtime: String,
    provider: String,
    received_through: usize,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Exchange {
    id: String,
    lane_id: String,
    runtime: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    effort: String,
    status: String,
    items: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    handoff: Option<Value>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Conversation {
    id: String,
    root: String,
    title: String,
    updated_at: u64,
    lanes: Vec<Lane>,
    exchanges: Vec<Exchange>,
}

fn valid_id(id: &str) -> bool {
    let native = id.strip_prefix("agy:").unwrap_or(id);
    !native.is_empty()
        && native.len() <= 128
        && native
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn valid_lane(lane: &Lane) -> bool {
    valid_id(&lane.id)
        && matches!(lane.runtime.as_str(), "codex" | "agy")
        && (lane.runtime == "agy") == lane.id.starts_with("agy:")
        && lane.provider.len() <= 128
}

fn hex_bytes(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The shared transcript lives in application data. Native threads remain
/// independently resumable by their own providers.
pub struct ConversationStore {
    directory: PathBuf,
}

impl ConversationStore {
    pub fn new(directory: PathBuf) -> Self {
        Self { directory }
    }

    fn project(&self, root: &str) -> PathBuf {
        self.directory
            .join(hex_bytes(&Sha256::digest(root.as_bytes())))
    }

    fn path(&self, root: &str, id: &str) -> Result<PathBuf, String> {
        if !valid_id(id) {
            return Err("Invalid conversation ID.".into());
        }
        Ok(self.project(root).join(format!(
            "{}.json",
            hex_bytes(&Sha256::digest(id.as_bytes()))
        )))
    }

    fn lock(path: &Path, extension: &str) -> Result<File, String> {
        OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path.with_extension(extension))
            .map_err(|error| error.to_string())
    }

    pub fn claim(&self, root: &str, id: &str) -> Result<File, String> {
        let path = self.path(root, id)?;
        fs::create_dir_all(self.project(root)).map_err(|error| error.to_string())?;
        let file = Self::lock(&path, "active")?;
        file.try_lock().map_err(|_| "This conversation is currently running in another window. Try again after it finishes.".to_owned())?;
        Ok(file)
    }

    fn read(path: &Path, root: &str) -> Result<Option<Conversation>, String> {
        match fs::read(path) {
            Ok(bytes) => {
                let record: Conversation =
                    serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
                if record.root != root {
                    return Err("Conversation project mismatch.".into());
                }
                Ok(Some(record))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn write(path: &Path, record: &Conversation) -> Result<(), String> {
        let temporary = path.with_extension("tmp");
        let bytes = serde_json::to_vec(record).map_err(|error| error.to_string())?;
        fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
        fs::rename(&temporary, path).map_err(|error| error.to_string())
    }

    fn list(&self, root: &str) -> Result<Value, String> {
        let files = match fs::read_dir(self.project(root)) {
            Ok(files) => files,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(json!([])),
            Err(error) => return Err(error.to_string()),
        };
        let mut summaries = Vec::new();
        for file in files {
            let file = file.map_err(|error| error.to_string())?;
            if file.path().extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }
            if let Some(record) = Self::read(&file.path(), root)? {
                let last = record.exchanges.last();
                summaries.push(json!({"id":record.id,"title":record.title,"updatedAt":record.updated_at,
                    "lanes":record.lanes,"last":last.map(|turn| json!({"runtime":turn.runtime,"laneId":turn.lane_id,"model":turn.model,"effort":turn.effort}))}));
            }
        }
        Ok(json!(summaries))
    }

    pub fn request(&self, root: &str, method: &str, params: &Value) -> Result<Value, String> {
        if method == "list" {
            return self.list(root);
        }
        let id = params["id"].as_str().ok_or("Missing conversation ID.")?;
        let path = self.path(root, id)?;
        if method == "get" {
            return Ok(json!(Self::read(&path, root)?));
        }
        fs::create_dir_all(self.project(root)).map_err(|error| error.to_string())?;
        let lock = Self::lock(&path, "lock")?;
        lock.lock().map_err(|error| error.to_string())?;
        let existing = Self::read(&path, root)?;
        if method == "create" {
            if let Some(record) = existing {
                return Ok(json!(record));
            }
            let lane: Lane = serde_json::from_value(params["lane"].clone())
                .map_err(|error| error.to_string())?;
            let exchanges: Vec<Exchange> = serde_json::from_value(params["exchanges"].clone())
                .map_err(|error| error.to_string())?;
            if !valid_lane(&lane) || lane.id != id || lane.received_through > exchanges.len() {
                return Err("Invalid initial conversation lane.".into());
            }
            let record = Conversation {
                id: id.into(),
                root: root.into(),
                title: params["title"]
                    .as_str()
                    .unwrap_or("Conversation")
                    .chars()
                    .take(140)
                    .collect(),
                updated_at: crate::ai::now(),
                lanes: vec![lane],
                exchanges,
            };
            Self::write(&path, &record)?;
            return Ok(json!(record));
        }
        let mut record = existing.ok_or("Conversation is unavailable.")?;
        match method {
            "link" => {
                let lane: Lane = serde_json::from_value(params["lane"].clone())
                    .map_err(|error| error.to_string())?;
                if !valid_lane(&lane) || lane.received_through != 0 {
                    return Err("Invalid additional conversation lane.".into());
                }
                if !record.lanes.iter().any(|current| {
                    current.runtime == lane.runtime && current.provider == lane.provider
                }) {
                    if record.lanes.iter().any(|current| current.id == lane.id) {
                        return Err("Conversation lane already linked.".into());
                    }
                    record.lanes.push(lane);
                }
            }
            "append" => {
                let exchange: Exchange = serde_json::from_value(params["exchange"].clone())
                    .map_err(|error| error.to_string())?;
                let through = params["through"]
                    .as_u64()
                    .ok_or("Missing conversation context cursor.")?
                    as usize;
                if record.exchanges.iter().any(|turn| turn.id == exchange.id) {
                    return Ok(json!(record));
                }
                if through > record.exchanges.len() {
                    return Err("Invalid conversation context cursor.".into());
                }
                let lane = record
                    .lanes
                    .iter_mut()
                    .find(|lane| lane.id == exchange.lane_id && lane.runtime == exchange.runtime)
                    .ok_or("Conversation lane is unavailable.")?;
                // An interrupted/failed run may not have consumed the entire handoff.
                if exchange.status == "completed" {
                    lane.received_through = lane.received_through.max(through);
                }
                record.exchanges.push(exchange);
            }
            _ => return Err("Unsupported conversation request.".into()),
        }
        record.updated_at = crate::ai::now();
        Self::write(&path, &record)?;
        Ok(json!(record))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transcript_is_project_scoped_idempotent_and_keeps_lane_cursors() {
        let directory = std::env::temp_dir().join(format!(
            "math-workspace-conversation-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let store = ConversationStore::new(directory.clone());
        let lane = |id: &str, runtime: &str, provider: &str| json!({"id":id,"runtime":runtime,"provider":provider,"receivedThrough":0});
        store.request("/one", "create", &json!({"id":"first","title":"Proof","lane":lane("first","codex","official"),"exchanges":[]})).unwrap();
        store
            .request(
                "/one",
                "link",
                &json!({"id":"first","lane":lane("agy:second","agy","agy")}),
            )
            .unwrap();
        let append = |id: &str, lane_id: &str, runtime: &str, status: &str, through: usize| {
            store.request("/one", "append", &json!({"id":"first","through":through,
                "exchange":{"id":id,"laneId":lane_id,"runtime":runtime,"status":status,"items":[]}})).unwrap()
        };
        append("a", "first", "codex", "completed", 0);
        append("b", "agy:second", "agy", "completed", 1);
        let result = append("b", "agy:second", "agy", "completed", 1);
        assert_eq!(result["exchanges"].as_array().unwrap().len(), 2);
        let result = append("c", "first", "codex", "failed", 2);
        assert_eq!(result["lanes"][0]["receivedThrough"], 0);
        assert_eq!(result["lanes"][1]["receivedThrough"], 1);
        assert_eq!(
            store
                .request("/two", "get", &json!({"id":"first"}))
                .unwrap(),
            Value::Null
        );
        assert!(store
            .request("/one", "get", &json!({"id":"../../outside"}))
            .is_err());
        let lock = store.claim("/one", "first").unwrap();
        assert!(store.claim("/one", "first").is_err());
        drop(lock);
        drop(store.claim("/one", "first").unwrap());
        fs::remove_dir_all(directory).unwrap();
    }
}
