use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
use objc2_foundation::{NSString, NSURL};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const TRAILER_WINDOW: &str = "youtube-trailer";

pub fn open(parent: &WebviewWindow, video_id: &str) -> Result<(), String> {
    if parent.label() != "main" {
        return Err("Only the Litefin window can open a trailer".into());
    }
    if video_id.len() != 11
        || !video_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid YouTube video ID".into());
    }

    let app = parent.app_handle();
    let referer = format!("https://{}/", app.config().identifier.to_ascii_lowercase());
    let destination =
        format!("https://www.youtube.com/embed/{video_id}?autoplay=1&playsinline=1&rel=0");

    let window = match app.get_webview_window(TRAILER_WINDOW) {
        Some(window) => window,
        None => WebviewWindowBuilder::new(
            app,
            TRAILER_WINDOW,
            WebviewUrl::External(tauri::Url::parse("about:blank").map_err(|err| err.to_string())?),
        )
        .title("Litefin · YouTube")
        .inner_size(960.0, 540.0)
        .center()
        .parent(parent)
        .map_err(|err| err.to_string())?
        .on_navigation(|url| {
            url.as_str() == "about:blank"
                || (url.scheme() == "https" && url.host_str() == Some("www.youtube.com"))
        })
        .build()
        .map_err(|err| err.to_string())?,
    };

    window
        .with_webview(move |platform| {
            let Some(url) = NSURL::URLWithString(&NSString::from_str(&destination)) else {
                return;
            };
            let referer = NSString::from_str(&referer);
            let header = NSString::from_str("Referer");
            // Tauri provides the WKWebView pointer on its UI thread. Load the
            // embed directly with the bundle ID as YouTube's required Referer.
            unsafe {
                let webview = &*platform.inner().cast::<AnyObject>();
                let request: Retained<AnyObject> =
                    msg_send![class!(NSMutableURLRequest), requestWithURL: &*url];
                let _: () = msg_send![&*request, setValue: &*referer, forHTTPHeaderField: &*header];
                let _: Option<Retained<AnyObject>> = msg_send![webview, loadRequest: &*request];
            }
        })
        .map_err(|err| err.to_string())?;
    window.set_focus().map_err(|err| err.to_string())
}
