use crate::core::models::{ConnectionStatus, RlEvent};
use crate::core::parser::parse_event;
use crate::error::AppResult;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, RwLock};
use tokio::time::{sleep, Duration};
use tracing::{debug, error, info, warn};

/// Default Rocket League Stats API TCP port.
pub const DEFAULT_RL_PORT: u16 = 49123;
pub const DEFAULT_RL_HOST: &str = "127.0.0.1";
const MAX_PENDING_BYTES: usize = 4 * 1024 * 1024;

/// Handle used to send Stats API commands (`ChangePOV`, `SetMatchPaused`, …)
/// to the game over the same TCP socket the events arrive on.
///
/// Commands can only be delivered while a match is streaming; when the game
/// is closed `try_send` reports a closed/full channel instead of blocking.
#[derive(Clone)]
pub struct CommandSender {
    tx: mpsc::Sender<String>,
}

impl CommandSender {
    /// Non-blocking send. Returns `false` when the game is not streaming.
    pub fn send(&self, command_json: String) -> bool {
        self.tx.try_send(command_json).is_ok()
    }

    pub async fn send_async(&self, command_json: String) -> Result<(), String> {
        self.tx
            .send(command_json)
            .await
            .map_err(|_| "Rocket League is not streaming".to_string())
    }
}

/// Ingestor handle returned to the application layer.
pub struct IngestorHandle {
    pub event_rx: mpsc::Receiver<RlEvent>,
    pub status: Arc<RwLock<ConnectionStatus>>,
    pub game_running: Arc<AtomicBool>,
    pub commands: CommandSender,
}

/// Start the TCP ingestor as a background Tokio task.
/// Returns a channel receiver for parsed events and a shared connection status.
pub fn start_ingestor(port: u16, game_running: Arc<AtomicBool>) -> IngestorHandle {
    let (event_tx, event_rx) = mpsc::channel::<RlEvent>(1024);
    let (command_tx, mut command_rx) = mpsc::channel::<String>(64);
    let status = Arc::new(RwLock::new(ConnectionStatus {
        connected: false,
        address: format!("{}:{}", DEFAULT_RL_HOST, port),
        last_error: None,
        reconnect_attempts: 0,
        game_running: false,
    }));

    let status_clone = Arc::clone(&status);
    let game_running_clone = Arc::clone(&game_running);
    thread::spawn(move || {
        let rt = match tokio::runtime::Runtime::new() {
            Ok(runtime) => runtime,
            Err(error) => {
                error!(%error, "Failed to create the ingestor runtime");
                return;
            }
        };
        rt.block_on(async move {
            if let Err(e) = ingestor_loop(
                status_clone,
                event_tx,
                &mut command_rx,
                port,
                game_running_clone,
            )
            .await
            {
                error!(error = %e, "Ingestor loop terminated unexpectedly");
            }
        });
    });

    IngestorHandle {
        event_rx,
        status,
        game_running,
        commands: CommandSender { tx: command_tx },
    }
}

async fn ingestor_loop(
    status: Arc<RwLock<ConnectionStatus>>,
    event_tx: mpsc::Sender<RlEvent>,
    command_rx: &mut mpsc::Receiver<String>,
    port: u16,
    game_running: Arc<AtomicBool>,
) -> AppResult<()> {
    let mut backoff_seconds = 1u64;
    let max_backoff = 5u64;

    loop {
        // Before attempting to connect, check if the game is running.
        // If not, use a slow poll interval to avoid spamming connection attempts.
        if !game_running.load(Ordering::SeqCst) {
            sleep(Duration::from_secs(5)).await;
            // Update status to reflect game is not running
            {
                let mut s = status.write().await;
                s.connected = false;
                s.game_running = false;
                if s.last_error.is_none() {
                    s.last_error = Some("Rocket League is not running".into());
                }
            }
            continue;
        }

        let address = format!("{}:{}", DEFAULT_RL_HOST, port);
        info!(%address, "Attempting to connect to Rocket League Stats API");

        {
            let mut s = status.write().await;
            s.game_running = true;
        }

        match TcpStream::connect(&address).await {
            Ok(stream) => {
                info!(%address, "Connected to Rocket League Stats API");
                {
                    let mut s = status.write().await;
                    s.connected = true;
                    s.last_error = None;
                    s.reconnect_attempts = 0;
                }
                backoff_seconds = 1;

                if let Err(e) = read_events(stream, &event_tx, command_rx, &status).await {
                    warn!(error = %e, "Connection lost, will reconnect");
                    {
                        let mut s = status.write().await;
                        s.connected = false;
                        s.last_error = Some(e.to_string());
                    }
                }
            }
            Err(e) => {
                let err_msg = format!("Failed to connect: {}", e);
                warn!(%err_msg);
                {
                    let mut s = status.write().await;
                    s.connected = false;
                    s.last_error = Some(err_msg);
                    s.reconnect_attempts += 1;
                }
            }
        }

        // After connection loss or failure, wait with backoff before retrying.
        info!(seconds = backoff_seconds, "Waiting before reconnect");
        sleep(Duration::from_secs(backoff_seconds)).await;
        backoff_seconds = (backoff_seconds * 2).min(max_backoff);
    }
}

async fn read_events(
    stream: TcpStream,
    event_tx: &mpsc::Sender<RlEvent>,
    command_rx: &mut mpsc::Receiver<String>,
    status: &Arc<RwLock<ConnectionStatus>>,
) -> AppResult<()> {
    let (mut reader, mut writer) = stream.into_split();
    let mut read_buffer = [0u8; 8192];
    let mut framer = JsonFramer::default();

    loop {
        tokio::select! {
            // Outbound Stats API commands (`SetMatchPaused`, `ChangePOV`, …)
            // share the same socket the game streams events on.
            Some(command) = command_rx.recv() => {
                let payload = format!("{command}\n");
                if let Err(error) = writer.write_all(payload.as_bytes()).await {
                    warn!(error = %error, "Failed to write Stats API command");
                } else {
                    debug!(bytes = payload.len(), "Sent Stats API command");
                }
            }

            result = reader.read(&mut read_buffer) => {
                let bytes_read = result?;
                if bytes_read == 0 {
                    break;
                }

                debug!(bytes_read, "Received stats API chunk");
                // Raw bytes, not text: a multi-byte UTF-8 character (accents,
                // ñ, emoji, CJK names) can straddle two reads, and decoding
                // each chunk on its own would corrupt it into U+FFFD.
                let messages = framer.push(&read_buffer[..bytes_read]);
                for message in messages {
                    match parse_event(&message) {
                        Ok(event) => {
                            if event_tx.send(event).await.is_err() {
                                error!("Event channel closed, stopping ingestor read loop");
                                return Err(crate::error::AppError::ConnectionError(
                                    "Event channel closed".into(),
                                ));
                            }
                        }
                        Err(e) => {
                            warn!(error = %e, payload_bytes = message.len(), "Failed to parse event");
                        }
                    }
                }
            }
        }
    }

    {
        let mut s = status.write().await;
        s.connected = false;
        s.last_error = Some("Stream ended".into());
    }

    Ok(())
}

/// Incremental framer that splits the Stats API byte stream into complete
/// top-level JSON objects.
///
/// It works on bytes: the structural characters it tracks (`{`, `}`, `"`,
/// `\\`) are ASCII and never occur inside a multi-byte UTF-8 sequence, so a
/// character split across two socket reads is reassembled intact before the
/// object is decoded. Scan state survives between pushes, so each byte is
/// inspected once instead of rescanning the whole pending buffer per read.
#[derive(Default)]
struct JsonFramer {
    buffer: Vec<u8>,
    /// Next byte of `buffer` to scan.
    scan_pos: usize,
    /// Start of the object currently being read, if any.
    start: Option<usize>,
    depth: u32,
    in_string: bool,
    escaped: bool,
}

impl JsonFramer {
    fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buffer.extend_from_slice(bytes);
        let mut messages = self.drain_messages();

        if self.buffer.len() > MAX_PENDING_BYTES {
            warn!(
                pending_bytes = self.buffer.len(),
                "Discarding oversized incomplete Stats API payload"
            );
            messages.extend(self.resync());
        }

        messages
    }

    fn drain_messages(&mut self) -> Vec<String> {
        let mut messages = Vec::new();
        let mut consumed_until = 0usize;

        while self.scan_pos < self.buffer.len() {
            let byte = self.buffer[self.scan_pos];
            let index = self.scan_pos;
            self.scan_pos += 1;

            if self.in_string {
                if self.escaped {
                    self.escaped = false;
                } else if byte == b'\\' {
                    self.escaped = true;
                } else if byte == b'"' {
                    self.in_string = false;
                }
                continue;
            }

            match byte {
                // Strings only matter inside an object; a stray quote in
                // inter-object garbage must not swallow the next object.
                b'"' if self.depth > 0 => self.in_string = true,
                b'{' => {
                    if self.depth == 0 {
                        self.start = Some(index);
                    }
                    self.depth += 1;
                }
                b'}' if self.depth > 0 => {
                    self.depth -= 1;
                    if self.depth == 0 {
                        if let Some(start) = self.start.take() {
                            let end = index + 1;
                            messages.push(
                                String::from_utf8_lossy(&self.buffer[start..end]).into_owned(),
                            );
                            consumed_until = end;
                        }
                    }
                }
                _ => {}
            }
        }

        if self.depth == 0 {
            // Nothing in flight: everything scanned so far (objects plus any
            // garbage between them) can go.
            self.buffer.clear();
            self.scan_pos = 0;
            self.start = None;
        } else if let Some(start) = self.start {
            // Keep only the object in flight.
            let drop_until = start.max(consumed_until);
            if drop_until > 0 {
                self.buffer.drain(..drop_until);
                self.scan_pos -= drop_until;
                self.start = Some(start - drop_until);
            }
        }

        messages
    }

    /// Recover from an object that never closes: keep the most recent `{`
    /// as a fresh candidate and rescan from there.
    fn resync(&mut self) -> Vec<String> {
        let keep_from = self.buffer.iter().rposition(|&b| b == b'{');
        match keep_from {
            // The oversized object itself starts at 0: drop it whole.
            Some(index) if index > 0 => {
                self.buffer.drain(..index);
            }
            _ => self.buffer.clear(),
        }
        self.scan_pos = 0;
        self.start = None;
        self.depth = 0;
        self.in_string = false;
        self.escaped = false;
        // Rescan what is left to rebuild the in-flight state.
        self.drain_messages()
    }

    #[cfg(test)]
    fn pending(&self) -> &[u8] {
        &self.buffer
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;

    fn feed(chunks: &[&[u8]]) -> (Vec<String>, JsonFramer) {
        let mut framer = JsonFramer::default();
        let mut messages = Vec::new();
        for chunk in chunks {
            messages.extend(framer.push(chunk));
        }
        (messages, framer)
    }

    fn extract(input: &str) -> (Vec<String>, JsonFramer) {
        feed(&[input.as_bytes()])
    }

    #[test]
    fn extracts_multiple_concatenated_objects_and_drops_trailing_garbage() {
        let (messages, framer) = extract(r#"{"Event":"A"}{"Event":"B"}tail"#);
        assert_eq!(messages, vec![r#"{"Event":"A"}"#, r#"{"Event":"B"}"#]);
        assert!(framer.pending().is_empty());
    }

    #[test]
    fn reassembles_object_split_across_chunks() {
        let (messages, framer) = feed(&[br#"{"Event":"Match"#, b"Created\"}"]);
        assert_eq!(messages, vec![r#"{"Event":"MatchCreated"}"#]);
        assert!(framer.pending().is_empty());
    }

    #[test]
    fn keeps_incomplete_object_in_buffer() {
        let (messages, framer) = extract(r#"{"Event":"Unfinished"#);
        assert!(messages.is_empty());
        assert_eq!(framer.pending(), br#"{"Event":"Unfinished"#);
    }

    #[test]
    fn ignores_braces_and_quotes_inside_strings() {
        let (messages, framer) = extract(r#"{"Data":"{\"a\":\"}\"}"}"#);
        assert_eq!(messages, vec![r#"{"Data":"{\"a\":\"}\"}"}"#]);
        assert!(serde_json::from_str::<serde_json::Value>(&messages[0]).is_ok());
        assert!(framer.pending().is_empty());
    }

    #[test]
    fn handles_escaped_backslashes_before_closing_quote() {
        let (messages, framer) = extract(r#"{"a":"\\"}"#);
        assert_eq!(messages, vec![r#"{"a":"\\"}"#]);
        assert!(serde_json::from_str::<serde_json::Value>(&messages[0]).is_ok());
        assert!(framer.pending().is_empty());
    }

    #[test]
    fn empty_and_whitespace_buffers_yield_nothing() {
        let (messages, framer) = extract("");
        assert!(messages.is_empty());
        assert!(framer.pending().is_empty());

        let (messages, framer) = extract("   \n\t ");
        assert!(messages.is_empty());
        assert!(framer.pending().is_empty());
    }

    #[test]
    fn skips_garbage_before_and_between_nested_objects() {
        let (messages, framer) = extract(r#"noise{"a":1} junk {"b":{"c":2}}"#);
        assert_eq!(messages, vec![r#"{"a":1}"#, r#"{"b":{"c":2}}"#]);
        assert!(framer.pending().is_empty());
    }

    #[test]
    fn stray_quote_between_objects_does_not_swallow_the_next_one() {
        let (messages, _) = extract(r#"{"a":1}"{"b":2}"#);
        assert_eq!(messages, vec![r#"{"a":1}"#, r#"{"b":2}"#]);
    }

    #[test]
    fn multibyte_character_split_across_reads_survives() {
        let payload = r#"{"Name":"Ñandú 🚀 日本"}"#.as_bytes();
        // Split at every byte position, including inside each multi-byte
        // sequence, and make sure the decoded text is always intact.
        for split in 1..payload.len() {
            let (messages, framer) = feed(&[&payload[..split], &payload[split..]]);
            assert_eq!(
                messages,
                vec![r#"{"Name":"Ñandú 🚀 日本"}"#],
                "split at {split}"
            );
            assert!(framer.pending().is_empty());
        }
    }

    #[test]
    fn byte_by_byte_stream_matches_single_push() {
        let stream = r#"{"Event":"A","Data":{"x":"}{"}}{"Event":"B"}"#.as_bytes();
        let chunks: Vec<&[u8]> = stream.chunks(1).collect();
        let (messages, framer) = feed(&chunks);
        assert_eq!(
            messages,
            vec![r#"{"Event":"A","Data":{"x":"}{"}}"#, r#"{"Event":"B"}"#]
        );
        assert!(framer.pending().is_empty());
    }

    #[test]
    fn in_flight_object_is_kept_after_complete_ones() {
        let (messages, framer) = feed(&[br#"{"a":1}{"b":"#, br#"2}"#]);
        assert_eq!(messages, vec![r#"{"a":1}"#, r#"{"b":2}"#]);
        assert!(framer.pending().is_empty());

        let (messages, framer) = extract(r#"{"a":1}  {"b":"#);
        assert_eq!(messages, vec![r#"{"a":1}"#]);
        assert_eq!(framer.pending(), br#"{"b":"#);
    }

    #[test]
    fn oversized_unclosed_object_is_discarded_and_stream_recovers() {
        let mut framer = JsonFramer::default();
        let mut huge = Vec::from(&b"{\"junk\":\""[..]);
        huge.resize(MAX_PENDING_BYTES + 16, b'x');
        assert!(framer.push(&huge).is_empty());
        assert!(framer.pending().len() <= MAX_PENDING_BYTES);
        // The broken object started at byte 0, so it was dropped whole and
        // the next object parses normally.
        let messages = framer.push(br#"{"Event":"MatchCreated"}"#);
        assert_eq!(messages, vec![r#"{"Event":"MatchCreated"}"#]);
    }

    #[tokio::test]
    async fn read_events_reassembles_chunked_stream_into_parsed_events() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let writer = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            // One event split across two writes, then a second event.
            socket
                .write_all(br#"{"Event":"MatchCreated"}{"Event":"Match"#)
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(20)).await;
            socket.write_all(br#"Initialized"}"#).await.unwrap();
            tokio::time::sleep(Duration::from_millis(20)).await;
        });

        let (event_tx, mut event_rx) = mpsc::channel::<RlEvent>(16);
        let (_command_tx, mut command_rx) = mpsc::channel::<String>(4);
        let status = Arc::new(RwLock::new(ConnectionStatus {
            connected: true,
            address: "test".into(),
            last_error: None,
            reconnect_attempts: 0,
            game_running: true,
        }));

        let stream = TcpStream::connect(addr).await.unwrap();
        read_events(stream, &event_tx, &mut command_rx, &status)
            .await
            .unwrap();
        writer.await.unwrap();

        let first = event_rx.recv().await.unwrap();
        let second = event_rx.recv().await.unwrap();
        assert!(matches!(first, RlEvent::MatchCreated));
        assert!(matches!(second, RlEvent::MatchInitialized));

        let snapshot = status.read().await;
        assert!(!snapshot.connected);
        assert_eq!(snapshot.last_error.as_deref(), Some("Stream ended"));
    }
}
