// =============================================================================
// Litefin - Tauri v2 Application Library Entry Point
// =============================================================================
// Shared runtime entrypoint invoked across both Desktop targets (via main.rs)
// and Mobile targets (via Android JNI bindings).
// =============================================================================

// -----------------------------------------------------------------------------
// Module Imports
// -----------------------------------------------------------------------------
// Native UDP server discovery and Wake-on-LAN command handlers.
// -----------------------------------------------------------------------------
mod discovery;
#[cfg(target_os = "macos")]
mod youtube_trailer;

#[tauri::command]
async fn open_youtube_trailer(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] video_id: String,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        youtube_trailer::open(&window, &video_id)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Native YouTube trailer playback is only available on macOS".into())
    }
}

// -----------------------------------------------------------------------------
// Window Management Commands
// -----------------------------------------------------------------------------
// High-performance native window manipulation commands exposed directly to the
// frontend IPC bridge. Handles toggling desktop window fullscreen mode cleanly.
// -----------------------------------------------------------------------------
#[tauri::command]
async fn toggle_fullscreen(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
) -> Result<bool, String> {
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    {
        // Query current window presentation state from OS window handle
        let is_fullscreen = window.is_fullscreen().map_err(|e| e.to_string())?;

        // Invert fullscreen state for seamless toggle transition
        let target_state = !is_fullscreen;

        // Apply updated presentation state directly to OS window handle
        window.set_fullscreen(target_state).map_err(|e| e.to_string())?;

        // Return the new active fullscreen state to the frontend caller
        Ok(target_state)
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        // Android and Mobile targets run in immersive full-screen activities natively
        Ok(true)
    }
}

/// Mobile entrypoint macro required by Tauri v2 for Android JNI initialization.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // -------------------------------------------------------------------------
    // Initialize the Tauri application builder pipeline
    // -------------------------------------------------------------------------
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    // -------------------------------------------------------------------------
    // Android ExoPlayer Native Plugin Registration
    // -------------------------------------------------------------------------
    // Binds the native ExoPlayerPlugin.kt Android class into the Tauri runtime,
    // exposing low-latency hardware media decode commands directly to JavaScript.
    // Explicitly types Builder with default () config to satisfy DeserializeOwned.
    // -------------------------------------------------------------------------
    #[cfg(target_os = "android")]
    {
        builder = builder.plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("exoplayer")
                .setup(|_app, api| {
                    let _ = api.register_android_plugin("org.litefin.app", "ExoPlayerPlugin");
                    Ok(())
                })
                .build(),
        );
    }

    // -------------------------------------------------------------------------
    // Desktop Window State Restoration Plugin Registration
    // -------------------------------------------------------------------------
    // Automatically persists and restores desktop window positioning, physical
    // bounds, maximized state, and active display mapping across restarts.
    // Prevents startup coordinate drift and positioning glitches on desktop shells.
    // -------------------------------------------------------------------------
    #[cfg(not(target_os = "android"))]
    {
        builder = builder.plugin(tauri_plugin_window_state::Builder::default().build());
    }

    builder = builder.plugin(
        tauri_plugin_opener::Builder::new()
            .open_js_links_on_click(false)
            .build(),
    );

    let context = tauri::generate_context!();
    #[cfg(desktop)]
    let context = {
        let mut context = context;
        // Color the native window and WebView before the first HTML paint.
        // Android manages its launch background separately so ExoPlayer can
        // render beneath the transparent WebView.
        if let Some(window) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|window| window.label == "main")
        {
            window.background_color = Some(tauri::window::Color(0, 0, 0, 255));
        }
        context
    };

    builder
        // ---------------------------------------------------------------------
        // Native IPC Bridge Handler Registration
        // ---------------------------------------------------------------------
        // Exposes zero-dependency UDP server autodiscovery and Wake-on-LAN
        // commands directly to the Litefin frontend across Desktop and Android TV.
        // ---------------------------------------------------------------------
        .invoke_handler(tauri::generate_handler![
            discovery::discover_servers,
            discovery::cancel_server_discovery,
            discovery::send_wake_on_lan,
            open_youtube_trailer,
            toggle_fullscreen,
        ])
        // Run the application with generated context
        .run(context)
        .expect("Failed to initialize and run the Litefin application runtime");
}
