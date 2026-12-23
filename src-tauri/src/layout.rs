use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    path::PathBuf,
};

pub struct LayoutStore {
    path: PathBuf,
}

impl LayoutStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn read(&self) -> Value {
        fs::read(&self.path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .filter(|value| value.get("projects").is_some_and(Value::is_object))
            .unwrap_or_else(|| json!({"projects": {}}))
    }

    pub fn write(&self, patch: Value) -> Result<(), String> {
        if !patch.is_object()
            || serde_json::to_vec(&patch)
                .map_err(|error| error.to_string())?
                .len()
                > 512_000
        {
            return Err("Invalid workbench layout update.".into());
        }
        // The file lock also protects independent app processes from stale read/modify/write.
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.path.with_extension("lock"))
            .map_err(|error| error.to_string())?;
        lock.lock().map_err(|error| error.to_string())?;
        let mut current = self.read();
        merge(&mut current, patch)?;
        let bytes = serde_json::to_vec(&current).map_err(|error| error.to_string())?;
        if bytes.len() > 8 * 1024 * 1024 {
            return Err("Workbench layout is too large.".into());
        }
        let temporary = self.path.with_extension("tmp");
        fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
        fs::rename(&temporary, &self.path).map_err(|error| error.to_string())?;
        Ok(())
    }
}

fn merge(current: &mut Value, patch: Value) -> Result<(), String> {
    if let Some(project) = patch.get("project") {
        let root = project
            .get("root")
            .and_then(Value::as_str)
            .filter(|root| !root.is_empty() && root.len() < 4096)
            .ok_or("Invalid project layout identity.")?;
        let view = project
            .get("view")
            .filter(|view| view.get("tabs").is_some_and(Value::is_array))
            .ok_or("Invalid project layout.")?;
        current["projects"][root] = view.clone();
    }
    for key in [
        "chatOpen",
        "chatWidth",
        "preferences",
        "temporaryModel",
        "leanReviewModel",
    ] {
        if let Some(value) = patch.get(key) {
            current[key] = value.clone();
        }
    }
    if let Some(root) = patch.get("closedProject").and_then(Value::as_str) {
        if current.get("lastProject").and_then(Value::as_str) == Some(root) {
            current.as_object_mut().unwrap().remove("lastProject");
        }
    }
    if let Some(root) = patch.get("lastProject").and_then(Value::as_str) {
        current["lastProject"] = json!(root);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_patches_do_not_replace_other_windows() {
        let mut value = json!({"projects": {"/a": {"tabs": ["old"]}}, "lastProject": "/a"});
        merge(&mut value, json!({"project": {"root":"/b", "view":{"tabs":["b"], "sessions":{"groups":[]}}}, "lastProject":"/b"})).unwrap();
        merge(
            &mut value,
            json!({"project": {"root":"/a", "view":{"tabs":["a"]}}, "closedProject":"/a"}),
        )
        .unwrap();
        assert_eq!(value["projects"]["/a"]["tabs"], json!(["a"]));
        assert_eq!(value["projects"]["/b"]["tabs"], json!(["b"]));
        assert_eq!(value["lastProject"], "/b");
        merge(&mut value, json!({"closedProject":"/b"})).unwrap();
        assert!(value.get("lastProject").is_none());
    }
}
