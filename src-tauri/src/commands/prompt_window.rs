//! Generic post-match prompt window ("prompt").
//!
//! By default the card sits on top of the game WITHOUT taking focus: the match
//! flow is never interrupted, and it answers to a mouse click or to the right
//! stick (inputs Rocket League does not use on the results screen). Taking
//! focus is opt-in (`prompt_focus_enabled`) because on exclusive fullscreen
//! Windows minimizes the game when another window takes it.
//!
//! The window is created once and reused (hide, never destroy), mirroring the
//! overlay's teardown-race avoidance. Content is generic: `show_prompt_window`
//! carries a `{ kind, match_id }` payload and the frontend `PromptHost`
//! renders the matching prompt (mood today, anything tomorrow).

use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::core::window_utils::force_topmost;

pub const PROMPT_LABEL: &str = "prompt";

/// Logical window size; `PromptHost.tsx` positions the card with the same one.
const PROMPT_WIDTH: f64 = 600.0;
const PROMPT_HEIGHT: f64 = 260.0;

#[derive(Clone, Debug, Default, Serialize)]
pub struct PromptPayload {
    pub kind: String,
    pub match_id: i64,
    /// Whether the window takes focus from the game. The frontend uses it to
    /// pick the input map: full gamepad/keyboard, or right stick and mouse.
    pub take_focus: bool,
    /// `win` / `loss` / `draw`, so the card says which match it asks about.
    pub result: Option<String>,
    pub score_for: Option<i32>,
    pub score_against: Option<i32>,
}

/// A prompt triggered while its window is still cold-starting.
///
/// Tauri drops events emitted before the frontend JS registers its listener
/// (see tauri-apps/tauri#3484 and discussion #9303 — our exact symptom: the
/// window takes focus but renders empty because `prompt-open` fired while
/// React was still mounting). The official recommendation is a pull model:
/// the backend stores the payload and the frontend fetches it on mount via
/// `get_pending_prompt`. The push emit is kept for already-open windows.
#[derive(Clone, Debug)]
struct PendingPrompt {
    payload: PromptPayload,
    shown_at: Instant,
    timeout_secs: u64,
}

#[derive(Default)]
struct PendingStore {
    inner: Option<PendingPrompt>,
}

impl PendingStore {
    fn store(&mut self, payload: PromptPayload, timeout_secs: u64, now: Instant) {
        self.inner = Some(PendingPrompt {
            payload,
            shown_at: now,
            timeout_secs,
        });
    }

    /// The stored payload, if any, provided it has not outlived its timeout.
    /// Reads never consume: a slow mount retrying still finds it.
    fn fresh(&self, now: Instant) -> Option<PromptPayload> {
        self.inner.as_ref().and_then(|pending| {
            if now.saturating_duration_since(pending.shown_at)
                < Duration::from_secs(pending.timeout_secs.max(1))
            {
                Some(pending.payload.clone())
            } else {
                None
            }
        })
    }

    fn take(&mut self, match_id: Option<i64>) -> Option<PromptPayload> {
        let current_match_id = self.inner.as_ref()?.payload.match_id;
        if match_id.is_some_and(|expected| expected != current_match_id) {
            return None;
        }
        self.inner.take().map(|pending| pending.payload)
    }

    /// Whether the given prompt is already the one on screen. Used to make
    /// re-showing the same prompt a no-op: stealing focus again for a prompt
    /// the player is already looking at is what made the window feel like it
    /// flashed and reappeared.
    fn is_current(&self, payload: &PromptPayload) -> bool {
        self.inner
            .as_ref()
            .map(|pending| {
                pending.payload.kind == payload.kind && pending.payload.match_id == payload.match_id
            })
            .unwrap_or(false)
    }
}

static PENDING: Mutex<PendingStore> = Mutex::new(PendingStore { inner: None });
// Keep taking the payload and changing native visibility in order across
// the event processor, game watcher and command handlers.
static WINDOW_OPERATION: Mutex<()> = Mutex::new(());

fn window_operation_lock() -> std::sync::MutexGuard<'static, ()> {
    WINDOW_OPERATION
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn pending_lock() -> std::sync::MutexGuard<'static, PendingStore> {
    PENDING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Get the prompt window, creating it hidden on first use.
fn ensure_prompt_window(app: &tauri::AppHandle) -> Result<tauri::WebviewWindow, String> {
    if let Some(win) = app.get_webview_window(PROMPT_LABEL) {
        return Ok(win);
    }

    #[cfg(target_os = "windows")]
    let builder =
        WebviewWindowBuilder::new(app, PROMPT_LABEL, WebviewUrl::App("index.html".into()))
            .title("RL Prompt")
            .inner_size(PROMPT_WIDTH, PROMPT_HEIGHT)
            .center()
            // Keeps every later `show()` from activating the window, which is
            // what used to pull the player out of the game.
            .focused(false)
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .resizable(false)
            .minimizable(false)
            .maximizable(false)
            .shadow(false)
            .visible_on_all_workspaces(true);

    #[cfg(not(target_os = "windows"))]
    let builder =
        WebviewWindowBuilder::new(app, PROMPT_LABEL, WebviewUrl::App("index.html".into()))
            .title("RL Prompt")
            .inner_size(PROMPT_WIDTH, PROMPT_HEIGHT)
            .center()
            // Keeps every later `show()` from activating the window, which is
            // what used to pull the player out of the game.
            .focused(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .resizable(false)
            .minimizable(false)
            .maximizable(false)
            .shadow(false)
            .visible_on_all_workspaces(true);

    builder
        .build()
        .map_err(|e| format!("Failed to create prompt window: {e}"))
}

/// Create the prompt window hidden so its webview is warm before the first
/// match ends. Building a brand-new webview right after a match is what made
/// the window appear seconds late (or not at all on slow machines).
pub fn prewarm_prompt_window(app: &tauri::AppHandle) {
    if let Err(error) = ensure_prompt_window(app) {
        tracing::warn!(error = %error, "Could not pre-create the prompt window");
    }
}

/// Show the prompt window with a payload.
///
/// Focus stays in the game unless `payload.take_focus` is set. Hiding the
/// window later returns focus to the game automatically — never try to
/// re-focus the game programmatically; Windows foreground rules make that
/// unreliable.
pub fn show_prompt_window(
    app: &tauri::AppHandle,
    payload: PromptPayload,
    timeout_secs: u64,
) -> Result<(), String> {
    let _operation = window_operation_lock();
    let already_visible = app
        .get_webview_window(PROMPT_LABEL)
        .map(|win| win.is_visible().unwrap_or(false))
        .unwrap_or(false);

    // Same prompt already on screen: refresh nothing, steal no focus. This is
    // what makes a duplicate `match-finished` (a re-persist or an event replay)
    // harmless.
    if already_visible && pending_lock().is_current(&payload) {
        tracing::debug!(
            kind = %payload.kind,
            match_id = payload.match_id,
            "Prompt already visible; ignoring duplicate request"
        );
        return Ok(());
    }

    // Store first: a cold window misses the push emit below, so it pulls
    // the payload on mount instead. Order matters — store before build.
    pending_lock().store(payload.clone(), timeout_secs, Instant::now());
    let open = || {
        let win = ensure_prompt_window(app)?;
        // Must precede `show()`: a non-focusable window cannot be activated
        // by clicking it either.
        let _ = win.set_focusable(payload.take_focus);
        win.emit("prompt-open", &payload)
            .map_err(|e| format!("Failed to emit prompt-open: {e}"))?;
        win.show()
            .map_err(|e| format!("Failed to show prompt window: {e}"))?;
        Ok::<_, String>(win)
    };
    let win = match open() {
        Ok(win) => win,
        Err(error) => {
            let _ = hide_prompt_window(app, Some(payload.match_id));
            tracing::warn!(%error, match_id = payload.match_id, "Could not show mood prompt");
            return Err(error);
        }
    };
    // Force the native TOPMOST re-insertion; the builder flag is already
    // true so `set_always_on_top(true)` alone would be a no-op.
    force_topmost(&win);
    if payload.take_focus {
        // Best effort: on exclusive fullscreen this minimizes the game
        // (Windows behavior, documented in settings).
        let _ = win.set_focus();
        // Focusing can reorder topmost windows (the game may pull itself back
        // to the top of the band), so re-assert once more.
        force_topmost(&win);
    }
    tracing::info!(
        kind = %payload.kind,
        match_id = payload.match_id,
        "Prompt window shown"
    );
    Ok(())
}

/// Periodic keeper used while the prompt is on screen: alt-tabbing or the
/// game regaining focus can push it behind, and the prompt must stay visible
/// until the player answers or the timeout expires.
pub fn keep_prompt_on_top(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window(PROMPT_LABEL) {
        if win.is_visible().unwrap_or(false) {
            force_topmost(&win);
        }
    }
}

/// A game transition (next match, game closed) takes the card away. The
/// question is not lost: it is already waiting in the desktop app.
pub fn defer_prompt_window(app: &tauri::AppHandle) -> Result<(), String> {
    let _operation = window_operation_lock();
    hide_prompt_window(app, None)
}

fn hide_prompt_window(app: &tauri::AppHandle, match_id: Option<i64>) -> Result<(), String> {
    let Some(payload) = pending_lock().take(match_id) else {
        return Ok(());
    };
    let Some(win) = app.get_webview_window(PROMPT_LABEL) else {
        return Ok(());
    };
    let _ = win.emit("prompt-close", &payload);
    win.hide()
        .map_err(|e| format!("Failed to hide prompt window: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn show_prompt(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    kind: String,
    match_id: i64,
) -> Result<(), String> {
    let settings = crate::core::settings::get_settings(&state.db_pool).unwrap_or_default();
    // Id 0 is the "try it" button in Settings: a made-up match, never saved.
    let sample = match_id == 0;
    show_prompt_window(
        &app,
        PromptPayload {
            kind,
            match_id,
            take_focus: settings.prompt_focus_enabled,
            result: sample.then(|| "win".to_string()),
            score_for: sample.then_some(3),
            score_against: sample.then_some(2),
        },
        u64::from(settings.prompt_timeout_secs),
    )
}

/// Pull model for cold windows: returns the pending prompt if it has not
/// outlived its timeout, so a frontend that mounted after the push emit
/// still receives its payload. Called once by `PromptHost` on mount.
#[tauri::command]
pub async fn get_pending_prompt() -> Result<Option<PromptPayload>, String> {
    Ok(pending_lock().fresh(Instant::now()))
}

#[tauri::command]
pub async fn hide_prompt(app: tauri::AppHandle, match_id: i64) -> Result<(), String> {
    let _operation = window_operation_lock();
    hide_prompt_window(&app, Some(match_id))
}

#[tauri::command]
pub async fn get_prompt_state(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let visible = app
        .get_webview_window(PROMPT_LABEL)
        .map(|win| win.is_visible().unwrap_or(false))
        .unwrap_or(false);
    Ok(serde_json::json!({ "visible": visible }))
}

#[cfg(test)]
mod pending_store_tests {
    use super::*;
    use std::time::Duration;

    fn payload() -> PromptPayload {
        PromptPayload {
            kind: "mood".to_string(),
            match_id: 42,
            ..PromptPayload::default()
        }
    }

    #[test]
    fn fresh_payload_survives_slow_mounts_but_expires() {
        let mut store = PendingStore::default();
        assert!(store.fresh(Instant::now()).is_none());

        let shown = Instant::now();
        store.store(payload(), 30, shown);
        // A cold window mounting seconds later still gets it.
        let got = store
            .fresh(shown + Duration::from_secs(5))
            .expect("pending prompt must survive a slow mount");
        assert_eq!(got.match_id, 42);
        assert_eq!(got.kind, "mood");
        // Reads never consume: retries keep working.
        assert!(store.fresh(shown + Duration::from_secs(6)).is_some());
        // Past the timeout it is gone.
        assert!(store.fresh(shown + Duration::from_secs(31)).is_none());
    }

    #[test]
    fn clear_drops_the_pending_prompt() {
        let mut store = PendingStore::default();
        let shown = Instant::now();
        store.store(payload(), 30, shown);
        assert!(store.take(None).is_some());
        assert!(store.fresh(shown).is_none());
    }

    #[test]
    fn newer_payload_replaces_the_previous_one() {
        let mut store = PendingStore::default();
        let shown = Instant::now();
        store.store(payload(), 30, shown);
        store.store(
            PromptPayload {
                kind: "mood".to_string(),
                match_id: 43,
                ..PromptPayload::default()
            },
            30,
            shown + Duration::from_secs(1),
        );
        assert_eq!(
            store
                .fresh(shown + Duration::from_secs(2))
                .unwrap()
                .match_id,
            43
        );
    }

    #[test]
    fn duplicate_show_of_the_same_prompt_is_detected() {
        let mut store = PendingStore::default();
        let now = Instant::now();
        store.store(payload(), 30, now);

        assert!(store.is_current(&payload()), "same prompt must be a no-op");
        assert!(!store.is_current(&PromptPayload {
            kind: "mood".to_string(),
            match_id: 43,
            ..PromptPayload::default()
        }));
        assert!(!store.is_current(&PromptPayload {
            kind: "other".to_string(),
            match_id: 42,
            ..PromptPayload::default()
        }));

        assert!(store.take(Some(43)).is_none());
        assert!(store.is_current(&payload()));
        assert!(store.take(Some(42)).is_some());
        assert!(!store.is_current(&payload()));
    }
}
