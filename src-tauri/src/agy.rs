use crate::{
    agent::Runtime,
    ai::{self, AgyRecord},
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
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

struct Connection {
    generation: u64,
    child: Child,
    stdin: ChildStdin,
    ready: bool,
}
struct Permission {
    native_id: Value,
    event: Value,
}
struct Turn {
    id: String,
    first_item: usize,
    usage: Option<Value>,
}

#[derive(Default)]
struct Session {
    _lease: Option<std::fs::File>,
    replaying: bool,
    loaded: bool,
    review_only: bool,
    model: String,
    items: Vec<Value>,
    message: Option<(String, String, usize)>,
    tools: HashMap<String, usize>,
    turn: Option<Turn>,
    context_used: Option<u64>,
    context_window: Option<u64>,
}

impl Session {
    fn history(&self, cursor: usize, limit: usize) -> Value {
        let mut turns = Vec::new();
        let mut items = Vec::new();
        for item in &self.items {
            if item["type"] == "userMessage" && !items.is_empty() {
                turns.push(json!({"items":std::mem::take(&mut items)}));
            }
            items.push(item.clone());
        }
        if !items.is_empty() {
            turns.push(json!({"items":items}));
        }
        let count = turns.len();
        let data: Vec<_> = turns.into_iter().rev().skip(cursor).take(limit).collect();
        json!({"data":data,"nextCursor":(cursor + data.len() < count).then(|| (cursor + data.len()).to_string())})
    }

    fn add_chunk(
        &mut self,
        item_id: String,
        update: &Value,
        kind: &str,
    ) -> Option<(&'static str, Value)> {
        let text = update.pointer("/content/text").and_then(Value::as_str)?;
        if text.is_empty() {
            return None;
        }
        let message_id = update["messageId"].as_str().unwrap_or("");
        if let Some((previous_kind, previous_id, index)) = &self.message {
            if previous_kind == kind && previous_id == message_id {
                let item = &mut self.items[*index];
                let combined = item["text"].as_str().unwrap_or("").to_owned() + text;
                item["text"] = json!(combined);
                let method = if kind == "agentMessage" {
                    "item/agentMessage/delta"
                } else if kind == "reasoning" {
                    "item/reasoning/summaryTextDelta"
                } else {
                    "item/started"
                };
                let params = if kind == "userMessage" {
                    json!({"item":item})
                } else {
                    json!({"itemId":item["id"],"delta":text})
                };
                return Some((method, params));
            }
        }
        let item = json!({"id":item_id,"type":kind,"text":text});
        self.message = Some((kind.into(), message_id.into(), self.items.len()));
        self.items.push(item.clone());
        Some(("item/started", json!({"item":item})))
    }

    fn tool_update(&mut self, id: String, update: &Value) -> Option<(&'static str, Value)> {
        self.message = None;
        let tool_id = update["toolCallId"].as_str()?;
        let index = *self.tools.entry(tool_id.into()).or_insert_with(|| {
            self.items
                .push(json!({"id":id,"type":"mcpToolCall","server":"AGY"}));
            self.items.len() - 1
        });
        let item = &mut self.items[index];
        for (source, target) in [
            ("title", "tool"),
            ("status", "status"),
            ("rawInput", "arguments"),
            ("rawOutput", "result"),
            ("content", "content"),
            ("locations", "locations"),
        ] {
            if let Some(value) = update.get(source) {
                item[target] = value.clone();
            }
        }
        let done = matches!(item["status"].as_str(), Some("completed" | "failed"));
        Some((
            if done {
                "item/completed"
            } else {
                "item/started"
            },
            json!({"item":item}),
        ))
    }
}

#[derive(Default)]
struct State {
    connection: Option<Connection>,
    pending: HashMap<u64, oneshot::Sender<Result<Value, String>>>,
    permissions: HashMap<String, Permission>,
    sessions: HashMap<String, Session>,
}

pub struct AgyClient {
    app: AppHandle,
    label: String,
    root: String,
    runtime: Runtime,
    state: Mutex<State>,
    connecting: Mutex<()>,
    operations: Mutex<()>,
    sequence: AtomicU64,
    closed: AtomicBool,
}

impl AgyClient {
    pub fn new(app: AppHandle, label: String, root: String, runtime: Runtime) -> Arc<Self> {
        Arc::new(Self {
            app,
            label,
            root,
            runtime,
            state: Mutex::new(State::default()),
            connecting: Mutex::new(()),
            operations: Mutex::new(()),
            sequence: AtomicU64::new(0),
            closed: AtomicBool::new(false),
        })
    }
    pub fn project(&self) -> &str {
        &self.root
    }
    fn next(&self) -> u64 {
        self.sequence.fetch_add(1, Ordering::Relaxed) + 1
    }
    fn thread_id(native: &str) -> String {
        format!("agy:{native}")
    }
    fn item_id(&self, native: &str) -> String {
        format!("agy:{native}:{}", self.next())
    }
    fn emit(&self, mut value: Value) {
        value["runtime"] = json!("agy");
        value["projectRoot"] = json!(self.root);
        let _ = self
            .app
            .emit_to(&self.label, "math-workspace:agent-event", value);
    }
    fn notify(&self, native: &str, method: &str, mut params: Value) {
        params["threadId"] = json!(Self::thread_id(native));
        self.emit(json!({"kind":"notification","method":method,"params":params}));
    }
    fn mcp_servers(&self) -> Value {
        json!([{"name":"math-workspace","command":self.runtime.node,"args":[self.runtime.cli.to_string_lossy(),"mcp","--root",self.root,"--desktop-tools","--conversation-store",self.runtime.conversations.to_string_lossy()],"env":[]}])
    }

    async fn send(&self, value: Value) -> Result<(), String> {
        let mut state = self.state.lock().await;
        let connection = state.connection.as_mut().ok_or("AGY is disconnected.")?;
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
        let id = self.next();
        let (sender, receiver) = oneshot::channel();
        self.state.lock().await.pending.insert(id, sender);
        if let Err(error) = self
            .send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await
        {
            self.state.lock().await.pending.remove(&id);
            return Err(error);
        }
        if method == "session/prompt" {
            return receiver.await.map_err(|_| "AGY disconnected.".to_owned())?;
        }
        match timeout(Duration::from_secs(60), receiver).await {
            Ok(value) => value.map_err(|_| "AGY disconnected.".to_owned())?,
            Err(_) => {
                self.state.lock().await.pending.remove(&id);
                Err(format!("AGY request timed out ({method})."))
            }
        }
    }

    async fn connect(self: &Arc<Self>) -> Result<(), String> {
        let _connecting = self.connecting.lock().await;
        if self.closed.load(Ordering::Acquire) {
            return Err("The AGY project connection is closed.".into());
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
        let settings = self.runtime.ai.settings()?;
        let mut child = Command::new(ai::binary("agy", &settings.agy_path))
            .args([
                "acp",
                "--sandbox",
                "--include-default-customizations=false",
                "--disable-telemetry=true",
            ])
            .current_dir(&self.root)
            .env("PATH", ai::runtime_path(&self.runtime.bin)?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Could not launch AGY ACP: {error}"))?;
        let stdin = child.stdin.take().ok_or("Could not open AGY input.")?;
        let stdout = child.stdout.take().ok_or("Could not open AGY output.")?;
        let generation = self.next();
        self.state.lock().await.connection = Some(Connection {
            generation,
            child,
            stdin,
            ready: false,
        });
        self.emit(json!({"kind":"connection","state":"connecting"}));
        let client = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                match lines.next_line().await {
                    Ok(Some(line)) if line.len() <= 32 * 1024 * 1024 => {
                        if let Ok(value) = serde_json::from_str::<Value>(&line) {
                            client.receive(generation, value).await;
                        }
                    }
                    _ => {
                        client.disconnect(generation, "AGY ACP disconnected.").await;
                        break;
                    }
                }
            }
        });
        let result = self.call("initialize", json!({"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false},"clientInfo":{"name":"math-workspace","version":env!("CARGO_PKG_VERSION")}})).await;
        match result {
            Ok(value) if value["protocolVersion"] == 1 => {
                let mut state = self.state.lock().await;
                state
                    .connection
                    .as_mut()
                    .filter(|connection| connection.generation == generation)
                    .ok_or("AGY disconnected during initialization.")?
                    .ready = true;
                drop(state);
                self.emit(json!({"kind":"connection","state":"ready"}));
                Ok(())
            }
            result => {
                let reason = result
                    .err()
                    .unwrap_or_else(|| "AGY did not negotiate ACP v1.".into());
                self.disconnect(generation, &reason).await;
                Err(reason)
            }
        }
    }

    async fn receive(&self, generation: u64, value: Value) {
        let mut state = self.state.lock().await;
        if !state
            .connection
            .as_ref()
            .is_some_and(|connection| connection.generation == generation)
        {
            return;
        }
        let Some(method) = value["method"].as_str() else {
            if let Some(id) = value["id"].as_u64() {
                if let Some(sender) = state.pending.remove(&id) {
                    let result = if let Some(error) = value.get("error") {
                        Err(error["message"]
                            .as_str()
                            .unwrap_or("AGY request failed.")
                            .into())
                    } else {
                        Ok(value["result"].clone())
                    };
                    let _ = sender.send(result);
                }
            }
            return;
        };
        let params = &value["params"];
        let native = params["sessionId"].as_str().unwrap_or("");
        if let Some(id) = value.get("id") {
            if method == "session/request_permission"
                && state
                    .sessions
                    .get(native)
                    .is_some_and(|session| session.turn.is_some() && !session.review_only)
            {
                let request_id = format!("agy-request:{}", self.next());
                let event = json!({"kind":"request","id":request_id,"method":"agy/requestPermission","params":{"threadId":Self::thread_id(native),"toolCall":params["toolCall"],"options":params["options"]},"projectRoot":self.root,"runtime":"agy"});
                state.permissions.insert(
                    request_id,
                    Permission {
                        native_id: id.clone(),
                        event: event.clone(),
                    },
                );
                drop(state);
                self.emit(event);
            } else {
                drop(state);
                let response = if method == "session/request_permission" {
                    json!({"result":{"outcome":{"outcome":"cancelled"}}})
                } else {
                    json!({"error":{"code":-32601,"message":"Unsupported ACP client request"}})
                };
                let mut response = response;
                response["jsonrpc"] = json!("2.0");
                response["id"] = id.clone();
                let _ = self.send(response).await;
            }
            return;
        }
        if method != "session/update" {
            return;
        }
        let Some(session) = state.sessions.get_mut(native) else {
            return;
        };
        let update = &params["update"];
        let live = session.turn.is_some() && !session.replaying;
        let event = match update["sessionUpdate"].as_str() {
            Some("user_message_chunk") if session.replaying => {
                session.add_chunk(self.item_id(native), update, "userMessage")
            }
            Some("agent_message_chunk") => {
                session.add_chunk(self.item_id(native), update, "agentMessage")
            }
            Some("agent_thought_chunk") => {
                session.add_chunk(self.item_id(native), update, "reasoning")
            }
            Some("tool_call" | "tool_call_update") => {
                session.tool_update(self.item_id(native), update)
            }
            Some("usage_update") => {
                if let Some(used) = update["used"].as_u64() {
                    session.context_used = Some(used);
                }
                if let Some(window) = update["size"].as_u64() {
                    session.context_window = Some(window);
                }
                if let Some(usage) = update.pointer("/_meta/antigravity/turnUsage") {
                    if let Some(turn) = &mut session.turn {
                        turn.usage = Some(usage.clone());
                    }
                }
                None
            }
            Some("session_info_update") => {
                if let Some(title) = update["title"].as_str().filter(|title| !title.is_empty()) {
                    let title = title.chars().take(140).collect::<String>();
                    let _ = self
                        .runtime
                        .ai
                        .edit_session(&self.root, native, |record| record.title = title.clone());
                    if live {
                        self.notify(native, "thread/name/updated", json!({"threadName":title}));
                    }
                }
                None
            }
            Some("plan") => {
                session.message = None;
                let item = json!({"id":self.item_id(native),"type":"plan","text":update["entries"].as_array().into_iter().flatten().map(|entry| format!("{} {}",entry["status"].as_str().unwrap_or(""),entry["content"].as_str().unwrap_or(""))).collect::<Vec<_>>().join("\n")});
                session.items.push(item.clone());
                Some(("item/completed", json!({"item":item})))
            }
            _ => None,
        };
        drop(state);
        if live {
            if let Some((method, params)) = event {
                self.notify(native, method, params);
            }
        }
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
        let connection = state.connection.take();
        for (_, sender) in state.pending.drain() {
            let _ = sender.send(Err(reason.into()));
        }
        let sessions = std::mem::take(&mut state.sessions);
        state.permissions.clear();
        drop(state);
        if let Some(mut connection) = connection {
            let _ = connection.child.kill().await;
        }
        drop(sessions);
        self.emit(json!({"kind":"connection","state":"disconnected","message":reason}));
    }

    pub fn active_now(&self) -> bool {
        if self.operations.try_lock().is_err() || self.connecting.try_lock().is_err() {
            return true;
        }
        self.state
            .try_lock()
            .map(|state| {
                !state.pending.is_empty()
                    || !state.permissions.is_empty()
                    || state
                        .sessions
                        .values()
                        .any(|session| session.turn.is_some())
            })
            .unwrap_or(true)
    }

    pub async fn close(&self, force: bool) -> Result<(), String> {
        let _operation = self.operations.lock().await;
        let _connecting = self.connecting.lock().await;
        let mut state = self.state.lock().await;
        if !force
            && (!state.pending.is_empty()
                || !state.permissions.is_empty()
                || state
                    .sessions
                    .values()
                    .any(|session| session.turn.is_some()))
        {
            return Err("This project has a running conversation or approval. Finish or interrupt it before closing the project.".into());
        }
        self.closed.store(true, Ordering::Release);
        let connection = state.connection.take();
        for (_, sender) in state.pending.drain() {
            let _ = sender.send(Err("AGY connection closed.".into()));
        }
        let sessions = std::mem::take(&mut state.sessions);
        state.permissions.clear();
        drop(state);
        if let Some(Connection {
            mut child, stdin, ..
        }) = connection
        {
            drop(stdin);
            if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
                let _ = child.kill().await;
            }
        }
        if force {
            for native in sessions.keys() {
                if self
                    .runtime
                    .ai
                    .session(&self.root, native)
                    .is_ok_and(|record| record.temporary)
                {
                    let _ = self.runtime.ai.forget_temporary(&self.root, native);
                }
            }
        }
        drop(sessions);
        self.emit(json!({"kind":"connection","state":"disconnected"}));
        Ok(())
    }

    pub async fn pending(&self) -> Vec<Value> {
        self.state
            .lock()
            .await
            .permissions
            .values()
            .map(|permission| permission.event.clone())
            .collect()
    }

    pub async fn respond(&self, id: &str, result: Option<Value>) -> Result<(), String> {
        let (native_id, outcome) = {
            let state = self.state.lock().await;
            let permission = state
                .permissions
                .get(id)
                .ok_or("This AGY permission request has already been resolved.")?;
            let outcome = result.unwrap_or_else(|| json!({"outcome":{"outcome":"cancelled"}}));
            if outcome.pointer("/outcome/outcome").and_then(Value::as_str) == Some("selected") {
                let option = outcome
                    .pointer("/outcome/optionId")
                    .and_then(Value::as_str)
                    .ok_or("Invalid permission option.")?;
                if !permission
                    .event
                    .pointer("/params/options")
                    .and_then(Value::as_array)
                    .is_some_and(|options| {
                        options
                            .iter()
                            .any(|entry| entry["optionId"].as_str() == Some(option))
                    })
                {
                    return Err("Unknown AGY permission option.".into());
                }
            } else if outcome.pointer("/outcome/outcome").and_then(Value::as_str)
                != Some("cancelled")
            {
                return Err("Invalid AGY permission response.".into());
            }
            (permission.native_id.clone(), outcome)
        };
        self.send(json!({"jsonrpc":"2.0","id":native_id,"result":outcome}))
            .await?;
        self.state.lock().await.permissions.remove(id);
        Ok(())
    }

    fn native_id<'a>(&self, params: &'a Value) -> Result<&'a str, String> {
        let id = params["threadId"]
            .as_str()
            .and_then(|id| id.strip_prefix("agy:"))
            .ok_or("Invalid AGY session ID.")?;
        self.runtime.ai.session(&self.root, id)?;
        Ok(id)
    }

    async fn load(&self, native: &str) -> Result<(), String> {
        if self
            .state
            .lock()
            .await
            .sessions
            .get(native)
            .is_some_and(|session| session.loaded)
        {
            return Ok(());
        }
        if self.runtime.ai.session(&self.root, native)?.review_only {
            return Err("This temporary review session expired. Start a new review.".into());
        }
        let lease = self.runtime.ai.reserve_session(native)?;
        self.state.lock().await.sessions.insert(
            native.into(),
            Session {
                _lease: Some(lease),
                replaying: true,
                ..Session::default()
            },
        );
        let result = self
            .call(
                "session/load",
                json!({"sessionId":native,"cwd":self.root,"mcpServers":self.mcp_servers()}),
            )
            .await;
        let mut state = self.state.lock().await;
        match result {
            Ok(result) if result["sessionId"].as_str().is_none_or(|id| id == native) => {
                let session = state
                    .sessions
                    .get_mut(native)
                    .ok_or("AGY disconnected during session load.")?;
                session.replaying = false;
                session.loaded = true;
                session.message = None;
                session.model = result
                    .pointer("/models/currentModelId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into();
                Ok(())
            }
            result => {
                state.sessions.remove(native);
                Err(result
                    .err()
                    .unwrap_or_else(|| "AGY loaded an unexpected session.".into()))
            }
        }
    }

    async fn create(&self, params: &Value, fork: Option<&str>) -> Result<Value, String> {
        let review_only = fork.is_none() && params["reviewOnly"].as_bool().unwrap_or(false);
        let mut request = json!({"cwd":self.root,"mcpServers":if review_only { json!([]) } else { self.mcp_servers() }});
        if let Some(id) = fork {
            request["sessionId"] = json!(id);
        }
        let result = self
            .call(
                if fork.is_some() {
                    "session/fork"
                } else {
                    "session/new"
                },
                request,
            )
            .await?;
        let native = result["sessionId"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() < 100)
            .ok_or("AGY did not return a valid session ID.")?;
        if review_only {
            if let Err(error) = self
                .call(
                    "session/set_mode",
                    json!({"sessionId":native,"modeId":"plan"}),
                )
                .await
            {
                let _ = self
                    .call("session/close", json!({"sessionId":native}))
                    .await;
                return Err(format!("Could not establish AGY review mode: {error}"));
            }
        }
        let lease = self.runtime.ai.reserve_session(native)?;
        let model = result
            .pointer("/models/currentModelId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let title = if let Some(id) = fork {
            format!("{} (fork)", self.runtime.ai.session(&self.root, id)?.title)
        } else {
            params["title"]
                .as_str()
                .unwrap_or("AGY conversation")
                .chars()
                .take(140)
                .collect()
        };
        let record = AgyRecord {
            id: native.into(),
            root: self.root.clone(),
            title,
            model: model.clone(),
            updated_at: ai::now(),
            usage: None,
            temporary: review_only || params["ephemeral"].as_bool().unwrap_or(false),
            review_only,
        };
        self.runtime.ai.insert_session(record.clone())?;
        if fork.is_some() {
            // Replay the new native session when opened; updates preceding its ID cannot be attributed yet.
            self.call("session/close", json!({"sessionId":native}))
                .await?;
            drop(lease);
        } else {
            self.state.lock().await.sessions.insert(
                native.into(),
                Session {
                    _lease: Some(lease),
                    loaded: true,
                    review_only,
                    model,
                    ..Session::default()
                },
            );
        }
        Ok(json!({"thread":record.thread()}))
    }

    pub async fn request(self: &Arc<Self>, method: &str, params: Value) -> Result<Value, String> {
        if self.closed.load(Ordering::Acquire) {
            return Err("The AGY project connection is closed.".into());
        }
        if method == "thread/list" {
            let query = params["searchTerm"].as_str().unwrap_or("").to_lowercase();
            let data: Vec<_> = self
                .runtime
                .ai
                .sessions(&self.root)?
                .into_iter()
                .filter(|session| query.is_empty() || session.title.to_lowercase().contains(&query))
                .map(|record| record.thread())
                .collect();
            return Ok(json!({"data":data,"nextCursor":null}));
        }
        if method == "thread/read" {
            return Ok(
                json!({"thread":self.runtime.ai.session(&self.root,self.native_id(&params)?)?.thread()}),
            );
        }
        if method == "turn/interrupt" {
            let native = self.native_id(&params)?;
            let state = self.state.lock().await;
            if !state
                .sessions
                .get(native)
                .and_then(|session| session.turn.as_ref())
                .is_some_and(|turn| params["turnId"].as_str() == Some(&turn.id))
            {
                return Err("No matching AGY turn is running.".into());
            }
            drop(state);
            self.send(
                json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":native}}),
            )
            .await?;
            return Ok(json!({}));
        }
        let _operation = self.operations.lock().await;
        if method == "thread/discard" {
            let native = params["threadId"]
                .as_str()
                .and_then(|id| id.strip_prefix("agy:"))
                .ok_or("Invalid AGY session ID.")?;
            if let Ok(record) = self.runtime.ai.session(&self.root, native) {
                if !record.temporary {
                    return Err("Only temporary AGY sessions may be discarded.".into());
                }
                let state = self.state.lock().await;
                let session = state.sessions.get(native);
                if session.is_some_and(|session| session.turn.is_some()) {
                    return Err("Finish or interrupt the AGY turn before closing it.".into());
                }
                let loaded = session.is_some_and(|session| session.loaded);
                drop(state);
                if loaded {
                    self.call("session/close", json!({"sessionId":native}))
                        .await?;
                    self.state.lock().await.sessions.remove(native);
                }
            }
            self.runtime.ai.forget_temporary(&self.root, native)?;
            return Ok(json!({}));
        }
        self.connect().await?;
        if method == "thread/start" {
            return self.create(&params, None).await;
        }
        let native = self.native_id(&params)?;
        match method {
            "thread/unsubscribe" => {
                let can_close = self
                    .state
                    .lock()
                    .await
                    .sessions
                    .get(native)
                    .is_some_and(|session| session.loaded && session.turn.is_none());
                if can_close {
                    self.call("session/close", json!({"sessionId":native}))
                        .await?;
                    self.state.lock().await.sessions.remove(native);
                }
                Ok(json!({}))
            }
            "thread/resume" => {
                self.load(native).await?;
                Ok(json!({"thread":self.runtime.ai.session(&self.root,native)?.thread()}))
            }
            "thread/turns/list" => {
                self.load(native).await?;
                let cursor = params["cursor"]
                    .as_str()
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                let limit = params["limit"].as_u64().unwrap_or(10).clamp(1, 50) as usize;
                let state = self.state.lock().await;
                let history = state
                    .sessions
                    .get(native)
                    .ok_or("AGY disconnected.")?
                    .history(cursor, limit);
                Ok(history)
            }
            "thread/fork" => {
                self.load(native).await?;
                self.create(&params, Some(native)).await
            }
            "turn/start" => {
                self.load(native).await?;
                self.start_turn(native, params.clone()).await
            }
            _ => Err("Unsupported AGY request.".into()),
        }
    }

    async fn start_turn(self: &Arc<Self>, native: &str, params: Value) -> Result<Value, String> {
        let model = params["model"]
            .as_str()
            .filter(|value| !value.is_empty())
            .ok_or("Choose an AGY model first.")?;
        let current = {
            let state = self.state.lock().await;
            let session = state.sessions.get(native).ok_or("AGY disconnected.")?;
            if session.turn.is_some() {
                return Err("An AGY turn is already running in this conversation.".into());
            }
            session.model.clone()
        };
        let input: Vec<_> = params["input"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                item["text"]
                    .as_str()
                    .map(|text| json!({"type":"text","text":text}))
            })
            .collect();
        if input.is_empty() {
            return Err("AGY needs a prompt.".into());
        }
        if current != model {
            self.call(
                "session/set_model",
                json!({"sessionId":native,"modelId":model}),
            )
            .await?;
        }
        self.runtime
            .ai
            .edit_session(&self.root, native, |record| record.model = model.into())?;
        let turn_id = self.item_id(native);
        let item = json!({"id":self.item_id(native),"type":"userMessage","content":input});
        {
            let mut state = self.state.lock().await;
            let session = state.sessions.get_mut(native).ok_or("AGY disconnected.")?;
            session.model = model.into();
            session.message = None;
            session.tools.clear();
            session.turn = Some(Turn {
                id: turn_id.clone(),
                first_item: session.items.len(),
                usage: None,
            });
            session.items.push(item.clone());
        }
        let turn = json!({"id":turn_id,"status":"inProgress","items":[item]});
        self.notify(native, "turn/started", json!({"turn":turn}));
        let client = self.clone();
        let native = native.to_owned();
        tauri::async_runtime::spawn(async move {
            let result = client
                .call("session/prompt", json!({"sessionId":native,"prompt":input}))
                .await;
            client.finish_turn(&native, result).await;
        });
        Ok(json!({"turn":turn}))
    }

    async fn finish_turn(&self, native: &str, result: Result<Value, String>) {
        let mut state = self.state.lock().await;
        let Some(session) = state.sessions.get_mut(native) else {
            return;
        };
        let Some(turn) = session.turn.take() else {
            return;
        };
        let items = session.items[turn.first_item..].to_vec();
        session.message = None;
        let reported = result
            .as_ref()
            .ok()
            .and_then(|value| value.get("usage"))
            .cloned()
            .or(turn.usage);
        let context_used = session.context_used;
        let context_window = session.context_window;
        let pending: Vec<_> = state
            .permissions
            .iter()
            .filter(|(_, permission)| {
                permission
                    .event
                    .pointer("/params/threadId")
                    .and_then(Value::as_str)
                    == Some(&Self::thread_id(native))
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in &pending {
            state.permissions.remove(id);
        }
        drop(state);
        for id in pending {
            self.notify(native, "serverRequest/resolved", json!({"requestId":id}));
        }
        if let Some(reported) = reported.filter(|value| value.is_object()) {
            let saved = self.runtime.ai.edit_session(&self.root, native, |record| {
                record.usage = Some(usage(
                    &reported,
                    record.usage.as_ref(),
                    context_used,
                    context_window,
                ));
            });
            if let Ok(record) = saved {
                self.notify(native, "agy/usage", json!({"usage":record.usage}));
            }
        }
        let (status, error) = match result {
            Ok(value) if value["stopReason"] == "cancelled" => ("interrupted", None),
            Ok(_) => ("completed", None),
            Err(error) => ("failed", Some(json!({"message":error}))),
        };
        self.notify(
            native,
            "turn/completed",
            json!({"turn":{"id":turn.id,"status":status,"items":items,"error":error}}),
        );
    }
}

fn usage(
    reported: &Value,
    previous: Option<&Value>,
    context_used: Option<u64>,
    context_window: Option<u64>,
) -> Value {
    let mut last = json!({});
    let mut total = json!({});
    for (key, field) in [
        ("input", "inputTokens"),
        ("cached", "cachedReadTokens"),
        ("cachedWrite", "cachedWriteTokens"),
        ("output", "outputTokens"),
        ("reasoning", "thoughtTokens"),
        ("tokens", "totalTokens"),
    ] {
        if let Some(value) = reported[field].as_u64() {
            last[key] = json!(value);
            total[key] = json!(previous
                .and_then(|usage| usage["total"][key].as_u64())
                .unwrap_or(0)
                .saturating_add(value));
        } else if let Some(value) = previous.and_then(|usage| usage["total"][key].as_u64()) {
            total[key] = json!(value);
        }
    }
    json!({"last":last,"total":total,"used":context_used,"window":context_window})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_reported_usage_accumulates_without_inventing_missing_counts() {
        let first = usage(
            &json!({"inputTokens":120,"cachedReadTokens":30,"outputTokens":10,"totalTokens":160}),
            None,
            Some(150),
            Some(1000),
        );
        let second = usage(
            &json!({"inputTokens":90,"outputTokens":7,"thoughtTokens":2,"totalTokens":97}),
            Some(&first),
            Some(220),
            Some(1000),
        );
        assert_eq!(second["last"]["input"], 90);
        assert_eq!(second["last"]["cached"], Value::Null);
        assert_eq!(
            second["total"],
            json!({"input":210,"cached":30,"output":17,"reasoning":2,"tokens":257})
        );
        assert_eq!(second["used"], 220);
        assert_eq!(second["window"], 1000);
    }
}
