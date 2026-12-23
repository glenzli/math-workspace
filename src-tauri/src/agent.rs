use crate::ai::{self, AiStore};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, Mutex},
    time::timeout,
};

#[derive(Clone)]
pub struct Runtime {
    pub node: PathBuf,
    pub cli: PathBuf,
    pub bin: PathBuf,
    pub ai: Arc<AiStore>,
    pub conversations: PathBuf,
}

struct Connection {
    generation: u64,
    child: Child,
    stdin: ChildStdin,
    ready: bool,
}

struct PendingCall {
    method: String,
    thread_id: Option<String>,
    sender: oneshot::Sender<Result<Value, String>>,
}

#[derive(Default)]
struct ConnectionState {
    connection: Option<Connection>,
    pending: HashMap<u64, PendingCall>,
    server_requests: HashMap<String, Value>,
    turns: HashMap<String, String>,
    completed_turns: HashSet<String>,
}

impl ConnectionState {
    fn active(&self) -> bool {
        !self.turns.is_empty()
            || !self.server_requests.is_empty()
            || self.pending.values().any(|call| {
                matches!(
                    call.method.as_str(),
                    "thread/start"
                        | "thread/fork"
                        | "thread/resume"
                        | "turn/start"
                        | "turn/steer"
                        | "turn/interrupt"
                )
            })
    }
}

pub struct DesktopCodex {
    app: AppHandle,
    window_label: String,
    project_root: String,
    runtime: Runtime,
    state: Mutex<ConnectionState>,
    connecting: Mutex<()>,
    sequence: AtomicU64,
    generation: AtomicU64,
    closed: AtomicBool,
}

impl DesktopCodex {
    pub fn new(
        app: AppHandle,
        window_label: String,
        project_root: String,
        runtime: Runtime,
    ) -> Arc<Self> {
        Arc::new(Self {
            app,
            window_label,
            project_root,
            runtime,
            state: Mutex::new(ConnectionState::default()),
            connecting: Mutex::new(()),
            sequence: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            closed: AtomicBool::new(false),
        })
    }

    pub fn project(&self) -> &str {
        &self.project_root
    }

    fn emit(&self, mut value: Value) {
        value["projectRoot"] = json!(&self.project_root);
        let _ = self.app.emit_to(
            self.window_label.as_str(),
            "math-workspace:agent-event",
            value,
        );
    }

    pub async fn request(self: &Arc<Self>, method: &str, params: Value) -> Result<Value, String> {
        self.connect().await?;
        self.call(method, params).await
    }

    async fn connect(self: &Arc<Self>) -> Result<(), String> {
        let _guard = self.connecting.lock().await;
        if self.closed.load(Ordering::Acquire) {
            return Err("The project conversation connection is closed.".into());
        }
        if self
            .state
            .lock()
            .await
            .connection
            .as_ref()
            .is_some_and(|connection| connection.ready)
        {
            return Ok(());
        }
        self.emit(json!({"kind":"connection","state":"connecting"}));
        let settings = self.runtime.ai.settings()?;
        let binary = ai::binary("codex", &settings.codex_path);
        let path = ai::runtime_path(&self.runtime.bin)?;
        // These overrides belong only to the independent app-server process.
        let mcp_command = format!(
            "mcp_servers.math-workspace.command={}",
            json!(self.runtime.node)
        );
        let mcp_args = format!(
            "mcp_servers.math-workspace.args={}",
            json!([
                self.runtime.cli,
                PathBuf::from("mcp"),
                PathBuf::from("--root"),
                PathBuf::from(&self.project_root),
                PathBuf::from("--desktop-tools"),
                PathBuf::from("--conversation-store"),
                self.runtime.conversations.clone()
            ])
        );
        let mut child = Command::new(binary)
            .args([
                "app-server",
                "--listen",
                "stdio://",
                "-c",
                &mcp_command,
                "-c",
                &mcp_args,
            ])
            .current_dir(&self.project_root)
            .env("PATH", path)
            .env("MATH_WORKSPACE_NODE", &self.runtime.node)
            .env("MATH_WORKSPACE_CLI", &self.runtime.cli)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Could not launch Codex App Server: {error}"))?;
        let stdin = child.stdin.take().ok_or("Could not open Codex input.")?;
        let stdout = child.stdout.take().ok_or("Could not open Codex output.")?;
        let generation = self.generation.fetch_add(1, Ordering::Relaxed) + 1;
        self.state.lock().await.connection = Some(Connection {
            generation,
            child,
            stdin,
            ready: false,
        });
        let client = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                match lines.next_line().await {
                    Ok(Some(line)) if line.len() <= 32 * 1024 * 1024 => {
                        if let Ok(value) = serde_json::from_str::<Value>(&line) {
                            client.receive(generation, value).await;
                        }
                    }
                    Ok(Some(_)) => {
                        client
                            .disconnect(generation, "Codex response exceeded the supported size.")
                            .await;
                        break;
                    }
                    _ => {
                        client
                            .disconnect(generation, "Codex App Server disconnected.")
                            .await;
                        break;
                    }
                }
            }
        });
        let initialized = self.call("initialize", json!({
            "clientInfo":{"name":"math_workspace","title":"Math Workspace","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":false,"requestAttestation":false}
        })).await;
        if let Err(error) = initialized {
            self.disconnect(generation, &error).await;
            return Err(error);
        }
        self.send(json!({"method":"initialized"})).await?;
        if let Some(connection) = self.state.lock().await.connection.as_mut() {
            connection.ready = true;
        }
        self.emit(json!({"kind":"connection","state":"ready"}));
        Ok(())
    }

    async fn send(&self, value: Value) -> Result<(), String> {
        let mut state = self.state.lock().await;
        let connection = state
            .connection
            .as_mut()
            .ok_or("Codex App Server is disconnected.")?;
        let mut bytes = serde_json::to_vec(&value).map_err(|error| error.to_string())?;
        bytes.push(b'\n');
        connection
            .stdin
            .write_all(&bytes)
            .await
            .map_err(|error| error.to_string())?;
        connection
            .stdin
            .flush()
            .await
            .map_err(|error| error.to_string())
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        let (sender, receiver) = oneshot::channel();
        self.state.lock().await.pending.insert(
            id,
            PendingCall {
                method: method.into(),
                thread_id: params
                    .get("threadId")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                sender,
            },
        );
        if let Err(error) = self
            .send(json!({"id":id,"method":method,"params":params}))
            .await
        {
            self.state.lock().await.pending.remove(&id);
            return Err(error);
        }
        let duration = if method == "initialize" { 20 } else { 60 };
        match timeout(Duration::from_secs(duration), receiver).await {
            Ok(Ok(value)) => value,
            Ok(Err(_)) => Err("Codex App Server disconnected.".into()),
            Err(_) => {
                self.state.lock().await.pending.remove(&id);
                Err(format!("Codex request timed out ({method})."))
            }
        }
    }

    async fn receive(&self, generation: u64, message: Value) {
        let mut state = self.state.lock().await;
        if !state
            .connection
            .as_ref()
            .is_some_and(|connection| connection.generation == generation)
        {
            return;
        }
        if let Some(method) = message.get("method").and_then(Value::as_str) {
            let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
            if let Some(id) = message.get("id") {
                let event = json!({"kind":"request","id":id,"method":method,"params":params,"projectRoot":self.project_root});
                state.server_requests.insert(id.to_string(), event.clone());
                drop(state);
                self.emit(event);
            } else {
                if method == "serverRequest/resolved" {
                    if let Some(id) = params.get("requestId") {
                        state.server_requests.remove(&id.to_string());
                    }
                }
                if let Some(thread) = params.get("threadId").and_then(Value::as_str) {
                    if method == "turn/started" {
                        if let Some(turn) = params.pointer("/turn/id").and_then(Value::as_str) {
                            state.turns.insert(thread.into(), turn.into());
                        }
                    } else if method == "turn/completed" {
                        if let Some(turn) = params.pointer("/turn/id").and_then(Value::as_str) {
                            state.completed_turns.insert(turn.into());
                        }
                        state.turns.remove(thread);
                    }
                }
                drop(state);
                self.emit(json!({"kind":"notification","method":method,"params":params}));
            }
        } else if let Some(id) = message.get("id").and_then(Value::as_u64) {
            if let Some(call) = state.pending.remove(&id) {
                let value = if let Some(error) = message.get("error") {
                    Err(error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("Codex request failed.")
                        .to_string())
                } else {
                    Ok(message.get("result").cloned().unwrap_or(Value::Null))
                };
                if call.method == "turn/start" {
                    if let (Some(thread_id), Ok(result)) = (call.thread_id, &value) {
                        if let Some(turn) = result.get("turn") {
                            let running = !matches!(
                                turn.get("status").and_then(Value::as_str),
                                Some("completed" | "failed" | "interrupted")
                            );
                            if let Some(turn_id) = turn.get("id").and_then(Value::as_str) {
                                if running && !state.completed_turns.contains(turn_id) {
                                    state.turns.insert(thread_id, turn_id.into());
                                }
                            }
                        }
                    }
                }
                let _ = call.sender.send(value);
            }
        }
    }

    pub async fn pending(&self) -> Vec<Value> {
        self.state
            .lock()
            .await
            .server_requests
            .values()
            .cloned()
            .collect()
    }

    pub async fn respond(
        &self,
        id: Value,
        result: Option<Value>,
        error: Option<String>,
    ) -> Result<(), String> {
        if !self
            .state
            .lock()
            .await
            .server_requests
            .contains_key(&id.to_string())
        {
            return Err("This request has already been resolved.".into());
        }
        let message = if let Some(reason) = error {
            json!({"id":id,"error":{"code":-32601,"message":reason}})
        } else {
            json!({"id":id,"result":result.unwrap_or_else(|| json!({}))})
        };
        self.send(message).await?;
        self.state
            .lock()
            .await
            .server_requests
            .remove(&id.to_string());
        Ok(())
    }

    async fn disconnect(&self, generation: u64, reason: &str) {
        let mut state = self.state.lock().await;
        if !state
            .connection
            .as_ref()
            .is_some_and(|connection| connection.generation == generation)
        {
            return;
        }
        if let Some(mut connection) = state.connection.take() {
            let _ = connection.child.start_kill();
        }
        for (_, call) in state.pending.drain() {
            let _ = call.sender.send(Err(reason.into()));
        }
        state.server_requests.clear();
        state.turns.clear();
        state.completed_turns.clear();
        drop(state);
        self.emit(json!({"kind":"connection","state":"disconnected","message":reason}));
    }

    pub fn active_now(&self) -> bool {
        self.state
            .try_lock()
            .map(|state| state.active())
            .unwrap_or(true)
    }

    pub async fn close(&self, force: bool) -> Result<(), String> {
        let _connecting = self.connecting.lock().await;
        let mut state = self.state.lock().await;
        if !force && state.active() {
            return Err("This project has a running conversation or approval. Finish or interrupt it before closing the project.".into());
        }
        self.closed.store(true, Ordering::Release);
        let connection = state.connection.take();
        for (_, call) in state.pending.drain() {
            let _ = call.sender.send(Err("Project connection closed.".into()));
        }
        state.server_requests.clear();
        state.turns.clear();
        state.completed_turns.clear();
        drop(state);
        if let Some(connection) = connection {
            let Connection {
                mut child, stdin, ..
            } = connection;
            drop(stdin);
            if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
                let _ = child.kill().await;
            }
        }
        self.emit(json!({"kind":"connection","state":"disconnected"}));
        Ok(())
    }
}
