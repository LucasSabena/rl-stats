use crate::core::settings::AppSettings;
use crate::core::window_utils::force_topmost;
use serde::Serialize;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const OVERLAY_LABEL: &str = "overlay";

#[derive(Clone, Debug, Serialize)]
pub struct OverlayWindowState {
    pub visible: bool,
    pub clickthrough: bool,
    pub opacity: f64,
    pub position_x: i32,
    pub position_y: i32,
    pub width: i32,
    pub height: i32,
}

/// Create or show the overlay window with settings from the database.
#[tauri::command]
pub async fn create_overlay_window(
    app: tauri::AppHandle,
    settings: tauri::State<'_, crate::AppState>,
) -> Result<OverlayWindowState, String> {
    let app_settings = {
        let pool = &settings.db_pool;
        crate::core::settings::get_settings(pool).unwrap_or_default()
    };

    show_overlay_window(&app, &app_settings)?;
    Ok(build_state(&app_settings, true))
}

/// Show the overlay, creating the window the first time.
///
/// Single entry point for the command and the process watcher. It never calls
/// `set_focus()`: stealing focus from a fullscreen game causes alt-tab-like
/// hitches, and re-asserting TOPMOST is enough to restore the z-order when
/// Rocket League was relaunched while the overlay was hidden.
pub fn show_overlay_window(app: &tauri::AppHandle, settings: &AppSettings) -> Result<(), String> {
    let win = match app.get_webview_window(OVERLAY_LABEL) {
        Some(win) => win,
        None => build_overlay_window(app, settings)?,
    };
    apply_overlay_settings(&win, settings)?;
    bring_overlay_to_front(&win);
    Ok(())
}

fn build_overlay_window(
    app: &tauri::AppHandle,
    settings: &AppSettings,
) -> Result<tauri::WebviewWindow, String> {
    let builder =
        WebviewWindowBuilder::new(app, OVERLAY_LABEL, WebviewUrl::App("index.html".into()))
            .title("RL Overlay")
            .inner_size(
                f64::from(settings.overlay_width),
                f64::from(settings.overlay_height),
            )
            .position(
                f64::from(settings.overlay_position_x),
                f64::from(settings.overlay_position_y),
            )
            .decorations(false)
            // `show()` activates the window unless it was built unfocused,
            // which pulled the player out of the game when the overlay came
            // back.
            .focused(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .minimizable(false)
            .maximizable(false)
            .shadow(false)
            .visible_on_all_workspaces(true);

    #[cfg(target_os = "windows")]
    let builder = builder.transparent(true);

    let win = builder
        .build()
        .map_err(|e| format!("Failed to create overlay window: {e}"))?;

    // The builder takes logical units but the stored geometry is physical, so
    // on a scaled display the overlay reopened somewhere else.
    let _ = win.set_position(tauri::PhysicalPosition::new(
        settings.overlay_position_x,
        settings.overlay_position_y,
    ));
    let _ = win.set_size(tauri::PhysicalSize::new(
        settings.overlay_width.max(1) as u32,
        settings.overlay_height.max(1) as u32,
    ));
    Ok(win)
}

/// Hide the overlay window without destroying its WebView.
///
/// Keeping one transparent WebView alive avoids native teardown races when the
/// overlay is toggled while Rocket League is rendering.
#[tauri::command]
pub async fn destroy_overlay_window(app: tauri::AppHandle) -> Result<OverlayWindowState, String> {
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(OverlayWindowState {
        visible: false,
        clickthrough: true,
        opacity: 0.0,
        position_x: 0,
        position_y: 0,
        width: 0,
        height: 0,
    })
}

/// Get current overlay window state.
#[tauri::command]
pub async fn get_overlay_window_state(
    app: tauri::AppHandle,
    settings: tauri::State<'_, crate::AppState>,
) -> Result<OverlayWindowState, String> {
    let app_settings = {
        let pool = &settings.db_pool;
        crate::core::settings::get_settings(pool).unwrap_or_default()
    };

    let visible = overlay_is_visible(&app);
    Ok(build_state(&app_settings, visible))
}

/// Move the overlay window to a new position and persist.
#[tauri::command]
pub async fn update_overlay_position(
    app: tauri::AppHandle,
    settings: tauri::State<'_, crate::AppState>,
    x: i32,
    y: i32,
) -> Result<OverlayWindowState, String> {
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        win.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
            x, y,
        )))
        .map_err(|e| e.to_string())?;
    }

    let mut app_settings = {
        let pool = &settings.db_pool;
        crate::core::settings::get_settings(pool).unwrap_or_default()
    };
    app_settings.overlay_position_x = x;
    app_settings.overlay_position_y = y;
    let pool = settings.db_pool.clone();
    crate::core::settings::set_settings(&pool, &app_settings).map_err(|e| e.to_string())?;

    let visible = overlay_is_visible(&app);
    Ok(build_state(&app_settings, visible))
}

/// Resize the overlay window and persist.
#[tauri::command]
pub async fn update_overlay_size(
    app: tauri::AppHandle,
    settings: tauri::State<'_, crate::AppState>,
    width: i32,
    height: i32,
) -> Result<OverlayWindowState, String> {
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        win.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
            width as u32,
            height as u32,
        )))
        .map_err(|e| e.to_string())?;
    }

    let mut app_settings = {
        let pool = &settings.db_pool;
        crate::core::settings::get_settings(pool).unwrap_or_default()
    };
    app_settings.overlay_width = width;
    app_settings.overlay_height = height;
    let pool = settings.db_pool.clone();
    crate::core::settings::set_settings(&pool, &app_settings).map_err(|e| e.to_string())?;

    let visible = overlay_is_visible(&app);
    Ok(build_state(&app_settings, visible))
}

/// Update overlay opacity and persist.
#[tauri::command]
pub async fn update_overlay_opacity(
    app: tauri::AppHandle,
    settings: tauri::State<'_, crate::AppState>,
    opacity: f64,
) -> Result<OverlayWindowState, String> {
    let opacity = opacity.clamp(0.1, 1.0);

    // Emit event to the overlay webview to update its CSS opacity
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = win.emit("overlay-opacity-changed", opacity);
    }

    let mut app_settings = {
        let pool = &settings.db_pool;
        crate::core::settings::get_settings(pool).unwrap_or_default()
    };
    app_settings.overlay_opacity = opacity;
    let pool = settings.db_pool.clone();
    crate::core::settings::set_settings(&pool, &app_settings).map_err(|e| e.to_string())?;

    let visible = overlay_is_visible(&app);
    Ok(build_state(&app_settings, visible))
}

/// Toggle clickthrough mode (pass clicks to game vs. interactable overlay).
#[tauri::command]
pub async fn set_overlay_clickthrough(
    app: tauri::AppHandle,
    settings: tauri::State<'_, crate::AppState>,
    clickthrough: bool,
) -> Result<OverlayWindowState, String> {
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        win.set_ignore_cursor_events(clickthrough)
            .map_err(|e| e.to_string())?;

        // Emit to the overlay so it can show/hide controls
        let _ = win.emit("overlay-clickthrough-changed", clickthrough);
    }

    let mut app_settings = {
        let pool = &settings.db_pool;
        crate::core::settings::get_settings(pool).unwrap_or_default()
    };
    app_settings.overlay_clickthrough = clickthrough;
    let pool = settings.db_pool.clone();
    crate::core::settings::set_settings(&pool, &app_settings).map_err(|e| e.to_string())?;

    let visible = overlay_is_visible(&app);
    Ok(build_state(&app_settings, visible))
}

/// Toggle overlay enabled state and persist. Creates or destroys the window.
#[tauri::command]
pub async fn toggle_overlay_enabled(
    app: tauri::AppHandle,
    settings: tauri::State<'_, crate::AppState>,
) -> Result<OverlayWindowState, String> {
    let mut app_settings = {
        let pool = &settings.db_pool;
        crate::core::settings::get_settings(pool).unwrap_or_default()
    };

    app_settings.overlay_enabled = !app_settings.overlay_enabled;
    let pool = settings.db_pool.clone();
    crate::core::settings::set_settings(&pool, &app_settings).map_err(|e| e.to_string())?;

    if app_settings.overlay_enabled {
        create_overlay_window(app.clone(), app.state::<crate::AppState>()).await
    } else {
        destroy_overlay_window(app).await
    }
}

/// Notify the overlay window that settings changed (fields, font scale, etc).
#[tauri::command]
pub async fn notify_overlay_settings_changed(
    app: tauri::AppHandle,
    settings: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    let app_settings = {
        let pool = &settings.db_pool;
        crate::core::settings::get_settings(pool).unwrap_or_default()
    };

    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = win.emit(
            "overlay-settings-updated",
            serde_json::json!({
                "showScore": app_settings.overlay_show_score,
                "showPlayers": app_settings.overlay_show_players,
                "showStats": app_settings.overlay_show_stats,
                "showTimer": app_settings.overlay_show_timer,
                "fontScale": app_settings.overlay_font_scale,
                "opacity": app_settings.overlay_opacity,
                "playerScope": app_settings.overlay_player_scope,
                "showNames": app_settings.overlay_show_names,
                "showPlayerScore": app_settings.overlay_show_player_score,
                "showBoost": app_settings.overlay_show_boost,
                "showMmr": app_settings.overlay_show_mmr,
                "showSpeed": app_settings.overlay_show_speed,
            }),
        );
    }

    Ok(())
}

/// Make overlay interactive temporarily (for repositioning via drag).
#[tauri::command]
pub async fn set_overlay_interactive(
    app: tauri::AppHandle,
    duration_secs: u64,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        // Enable interaction temporarily
        win.set_ignore_cursor_events(false)
            .map_err(|e| e.to_string())?;
        let _ = win.emit("overlay-interactive-mode", true);

        tokio::spawn(async move {
            tokio::time::sleep(tokio::time::Duration::from_secs(duration_secs)).await;
            if win.is_visible().unwrap_or(false) {
                finish_overlay_interaction(&win);
            }
        });
    }

    Ok(())
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/// End the reposition window: keep the spot the user dragged the overlay to
/// (it used to be forgotten on the next launch) and go back to the stored
/// click-through setting instead of forcing it on.
fn finish_overlay_interaction(win: &tauri::WebviewWindow) {
    let pool = win.state::<crate::AppState>().db_pool.clone();
    let clickthrough = match crate::core::settings::get_settings(&pool) {
        Ok(mut settings) => {
            if let Ok(position) = win.outer_position() {
                settings.overlay_position_x = position.x;
                settings.overlay_position_y = position.y;
                if let Err(e) = crate::core::settings::set_settings(&pool, &settings) {
                    tracing::warn!(error = %e, "Failed to save the overlay position");
                }
            }
            settings.overlay_clickthrough
        }
        Err(_) => true,
    };
    let _ = win.set_ignore_cursor_events(clickthrough);
    let _ = win.emit("overlay-interactive-mode", !clickthrough);
    let _ = win.app_handle().emit("overlay-position-saved", ());
}

/// Show the overlay and re-assert TOPMOST without stealing keyboard focus.
///
/// `always_on_top(true)` is set at creation, but that flag never changes when
/// the game or another topmost window takes the top spot, so a plain
/// `set_always_on_top(true)` is a no-op. `force_topmost` toggles it to force
/// the native re-insertion, and unlike `set_focus()` it never interrupts
/// gameplay.
pub fn bring_overlay_to_front(win: &tauri::WebviewWindow) {
    let _ = win.show();
    force_topmost(win);
}

/// Periodic keeper used while the game is running: alt-tabbing back into
/// Rocket League can push the overlay behind a game that is itself topmost.
pub fn keep_overlay_on_top(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        if win.is_visible().unwrap_or(false) {
            force_topmost(&win);
        }
    }
}

fn overlay_is_visible(app: &tauri::AppHandle) -> bool {
    app.get_webview_window(OVERLAY_LABEL)
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false)
}

fn apply_overlay_settings(
    win: &tauri::WebviewWindow,
    settings: &AppSettings,
) -> Result<(), String> {
    win.set_ignore_cursor_events(settings.overlay_clickthrough)
        .map_err(|e| e.to_string())?;

    // Emit initial settings to the overlay webview
    let _ = win.emit(
        "overlay-settings-updated",
        serde_json::json!({
            "showScore": settings.overlay_show_score,
            "showPlayers": settings.overlay_show_players,
            "showStats": settings.overlay_show_stats,
            "showTimer": settings.overlay_show_timer,
            "fontScale": settings.overlay_font_scale,
            "opacity": settings.overlay_opacity,
            "playerScope": settings.overlay_player_scope,
            "showNames": settings.overlay_show_names,
            "showPlayerScore": settings.overlay_show_player_score,
            "showBoost": settings.overlay_show_boost,
            "showMmr": settings.overlay_show_mmr,
            "showSpeed": settings.overlay_show_speed,
        }),
    );

    let _ = win.emit("overlay-opacity-changed", settings.overlay_opacity);
    let _ = win.emit(
        "overlay-clickthrough-changed",
        settings.overlay_clickthrough,
    );

    Ok(())
}

fn build_state(settings: &AppSettings, visible: bool) -> OverlayWindowState {
    OverlayWindowState {
        visible,
        clickthrough: settings.overlay_clickthrough,
        opacity: settings.overlay_opacity,
        position_x: settings.overlay_position_x,
        position_y: settings.overlay_position_y,
        width: settings.overlay_width,
        height: settings.overlay_height,
    }
}
