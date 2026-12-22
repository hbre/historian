//! Windows and the messages between them.
//!
//! The invisible `host` window runs the logic. The visible views (`log-<n>`, `diff`, `settings`)
//! can only send messages to it and receive its answers (see `capabilities/`).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::async_runtime::Mutex as AsyncMutex;
use tauri::ipc::Channel;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::zoom::Zoom;

const HOST: &str = "host";
pub const SETTINGS: &str = "settings";
const START: &str = "start";

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HostEvent {
    /// Started from the terminal or Finder; also from a second start while the app is running.
    Launch {
        cwd: PathBuf,
        args: Vec<String>,
    },
    Message {
        label: String,
        message: Value,
    },
    Closed {
        label: String,
    },
    /// Menu item "Settings…".
    Settings,
    /// Menu item "Change Trust…"; the window that had the focus, if there was one.
    ChangeTrust {
        label: Option<String>,
    },
}

/// A channel to a page, with the messages sent before the page was ready.
struct Outbox<T> {
    channel: Option<Channel<T>>,
    waiting: Vec<T>,
}

impl<T> Default for Outbox<T> {
    fn default() -> Self {
        Self {
            channel: None,
            waiting: Vec::new(),
        }
    }
}

impl<T: Serialize + Clone + Send + 'static> Outbox<T> {
    fn send(&mut self, message: T) {
        match &self.channel {
            Some(channel) => {
                // Fails only if the window is gone.
                let _ = channel.send(message);
            }
            None => self.waiting.push(message),
        }
    }

    fn attach(&mut self, channel: Channel<T>) {
        for message in self.waiting.drain(..) {
            let _ = channel.send(message);
        }
        self.channel = Some(channel);
    }
}

#[derive(Default)]
pub struct Views {
    host: Mutex<Outbox<HostEvent>>,
    views: Mutex<HashMap<String, Outbox<Value>>>,
    /// One `view_open` at a time: Tauri knows a window only after it was created, so two calls for
    /// one label would create two windows.
    opening: AsyncMutex<()>,
}

impl Views {
    pub fn notify_host(&self, event: HostEvent) {
        self.host.lock().unwrap().send(event);
    }

    /// Returns whether this was the last view.
    fn closed(&self, label: &str) -> bool {
        let empty = {
            let mut views = self.views.lock().unwrap();
            views.remove(label);
            views.is_empty()
        };
        self.notify_host(HostEvent::Closed {
            label: label.to_owned(),
        });
        empty
    }
}

/// Repository content must not lead a window with a bridge to another site.
fn is_own_page(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

fn window(app: &AppHandle, label: &str, page: &str) -> tauri::Result<WebviewWindow> {
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .on_navigation(is_own_page)
        // The host is never visible; without this WebKit may suspend it.
        .background_throttling(BackgroundThrottlingPolicy::Disabled);
    if label == HOST {
        builder = builder.visible(false).skip_taskbar(true);
    } else if label == SETTINGS {
        builder = builder
            .inner_size(600.0, 600.0)
            .min_inner_size(460.0, 300.0);
    } else if label == START {
        builder = builder
            .inner_size(640.0, 560.0)
            .min_inner_size(460.0, 300.0);
    } else {
        builder = builder
            .inner_size(1200.0, 800.0)
            .min_inner_size(600.0, 400.0);
    }
    #[cfg(feature = "probe")]
    if let Some(script) = std::env::var_os("HISTORIAN_PROBE") {
        builder = builder.initialization_script(std::fs::read_to_string(script)?);
    }
    let window = builder.build()?;
    if label == SETTINGS {
        crate::menu::remove(&window)?;
    }
    #[cfg(target_os = "linux")]
    {
        crate::settings::keep_theme(app, None);
        let handle = app.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::ThemeChanged(theme) = event {
                crate::settings::keep_theme(&handle, Some(*theme));
            }
        });
        crate::zoom::connect_keys(&window)?;
    }
    app.state::<Zoom>().apply(&window)?;
    #[cfg(windows)]
    crate::shortcuts::listen(&window)?;
    Ok(window)
}

pub fn focused(app: &AppHandle) -> Option<String> {
    app.webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
        .map(|window| window.label().to_owned())
}

pub fn open_host(app: &AppHandle) -> tauri::Result<()> {
    window(app, HOST, "host.html").map(|_| ())
}

#[tauri::command]
pub fn host_attach(views: State<'_, Views>, channel: Channel<HostEvent>) {
    views.host.lock().unwrap().attach(channel);
}

/// Errors of the host page, which has no visible console.
#[tauri::command]
pub fn host_log(message: String) {
    eprintln!("historian: {message}");
}

/// Opens a view, or brings an open one to the front.
#[tauri::command]
pub async fn view_open(
    app: AppHandle,
    views: State<'_, Views>,
    label: String,
    page: String,
    title: String,
) -> Result<(), String> {
    let _one = views.opening.lock().await;
    let open = match app.get_webview_window(&label) {
        Some(open) => open,
        None => {
            views
                .views
                .lock()
                .unwrap()
                .insert(label.clone(), Outbox::default());
            let opened = window(&app, &label, &page).map_err(|error| {
                views.views.lock().unwrap().remove(&label);
                error.to_string()
            })?;
            let handle = app.clone();
            opened.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed)
                    && handle.state::<Views>().closed(&label)
                {
                    handle.exit(0);
                }
            });
            opened
        }
    };
    open.set_title(&title)
        .and_then(|()| open.unminimize())
        .and_then(|()| open.set_focus())
        .map_err(|error| error.to_string())
}

/// Loads another page in an open view: the same one in another language. Nothing happens if the view
/// was closed. Not with `navigate`, which would keep the old page in the history of the window.
#[tauri::command]
pub async fn view_load(
    app: AppHandle,
    label: String,
    page: String,
    title: String,
) -> Result<(), String> {
    let Some(view) = app.get_webview_window(&label) else {
        return Ok(());
    };
    let url = view
        .url()
        .map_err(|error| error.to_string())?
        .join(&page)
        .map_err(|error| error.to_string())?;
    let url = Value::from(url.as_str());
    view.set_title(&title)
        .and_then(|()| view.eval(format!("location.replace({url})")))
        .map_err(|error| error.to_string())
}

/// Closes a view; nothing happens if it is not open.
#[tauri::command]
pub fn view_close(app: AppHandle, label: String) {
    if let Some(view) = app.get_webview_window(&label).filter(|_| label != HOST) {
        // Fails only if the window is gone.
        let _ = view.close();
    }
}

/// Ends the app if it has no window: after a start that opened none, nothing could be done with it.
#[tauri::command]
pub async fn exit_without_views(app: AppHandle, views: State<'_, Views>) -> Result<(), ()> {
    let _none = views.opening.lock().await;
    if views.views.lock().unwrap().is_empty() {
        app.exit(0);
    }
    Ok(())
}

#[tauri::command]
pub fn view_post(views: State<'_, Views>, label: String, message: Value) {
    if let Some(view) = views.views.lock().unwrap().get_mut(&label) {
        view.send(message);
    }
}

#[tauri::command]
pub fn view_attach(window: WebviewWindow, views: State<'_, Views>, channel: Channel<Value>) {
    if let Some(view) = views.views.lock().unwrap().get_mut(window.label()) {
        view.attach(channel);
    }
}

/// A message of a view. The label comes from the window, not from the page.
#[tauri::command]
pub fn view_send(window: WebviewWindow, views: State<'_, Views>, message: Value) {
    #[cfg(feature = "probe")]
    if let Some(line) = message.get("probe") {
        println!("{line}");
        if message.get("exit").is_some() {
            window.app_handle().exit(0);
        }
        return;
    }
    views.notify_host(HostEvent::Message {
        label: window.label().to_owned(),
        message,
    });
}
