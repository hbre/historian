//! The zoom of the pages: one level for all windows, changed in the menu "View" and kept for the
//! next start.

use std::io;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::files::replace_file;

pub const ZOOM_IN: &str = "zoom-in";
pub const ZOOM_OUT: &str = "zoom-out";
pub const ACTUAL_SIZE: &str = "zoom-reset";

/// macOS compares the typed character, so the name of the key on the number pad stands for every
/// "+". "=" would not work on keyboards with a "+" key of its own, for example German ones.
#[cfg(target_os = "macos")]
const ZOOM_IN_KEY: &str = "CmdOrCtrl+NumpadAdd";
#[cfg(not(target_os = "macos"))]
const ZOOM_IN_KEY: &str = "CmdOrCtrl+=";

const DEFAULT: u32 = 100;
/// In percent, ascending.
const LEVELS: [u32; 11] = [50, 67, 75, 80, 90, DEFAULT, 110, 125, 150, 175, 200];

pub struct Zoom {
    file: PathBuf,
    percent: Mutex<u32>,
}

impl Zoom {
    /// A file that is unreadable or has an unknown level counts as 100 %.
    pub fn load(file: PathBuf) -> Self {
        let percent = std::fs::read(&file)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .filter(|percent| LEVELS.contains(percent))
            .unwrap_or(DEFAULT);
        Self {
            file,
            percent: Mutex::new(percent),
        }
    }

    pub fn apply(&self, window: &WebviewWindow) -> tauri::Result<()> {
        window.set_zoom(f64::from(*self.percent.lock().unwrap()) / 100.0)
    }

    fn set(&self, percent: u32) -> io::Result<()> {
        *self.percent.lock().unwrap() = percent;
        replace_file(&self.file, &serde_json::to_vec(&percent)?)
    }
}

/// The level after a menu item; `None` if the item is not about the zoom.
fn next(item: &str, percent: u32) -> Option<u32> {
    match item {
        ZOOM_IN => LEVELS.into_iter().find(|level| *level > percent),
        ZOOM_OUT => LEVELS.into_iter().rev().find(|level| *level < percent),
        ACTUAL_SIZE => return Some(DEFAULT),
        _ => return None,
    }
    .or(Some(percent))
}

/// Adds the items to the menu "View", which only macOS has by default.
pub fn extend_menu(app: &AppHandle, menu: &Menu<tauri::Wry>) -> tauri::Result<()> {
    let actual = MenuItem::with_id(app, ACTUAL_SIZE, "Actual Size", true, Some("CmdOrCtrl+0"))?;
    let zoom_in = MenuItem::with_id(app, ZOOM_IN, "Zoom In", true, Some(ZOOM_IN_KEY))?;
    let zoom_out = MenuItem::with_id(app, ZOOM_OUT, "Zoom Out", true, Some("CmdOrCtrl+-"))?;
    let view = menu
        .items()?
        .iter()
        .filter_map(|item| item.as_submenu().cloned())
        .find(|submenu| submenu.text().is_ok_and(|text| text == "View"));
    match view {
        Some(view) => {
            let separator = PredefinedMenuItem::separator(app)?;
            view.insert_items(&[&actual, &zoom_in, &zoom_out, &separator], 0)
        }
        None => {
            let view = Submenu::with_items(app, "View", true, &[&actual, &zoom_in, &zoom_out])?;
            // After "File" and "Edit".
            menu.insert(&view, 2)
        }
    }
}

/// Changes the zoom of all windows if the menu item is one of `extend_menu`.
pub fn on_menu_item(app: &AppHandle, item: &str) {
    let zoom = app.state::<Zoom>();
    let percent = *zoom.percent.lock().unwrap();
    let Some(percent) = next(item, percent) else {
        return;
    };
    if let Err(error) = zoom.set(percent) {
        eprintln!("historian: the zoom could not be stored: {error}");
    }
    for window in app.webview_windows().into_values() {
        // Fails only if the window is gone.
        let _ = zoom.apply(&window);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_through_the_levels_and_stops_at_the_ends() {
        assert_eq!(next(ZOOM_IN, 100), Some(110));
        assert_eq!(next(ZOOM_OUT, 100), Some(90));
        assert_eq!(next(ZOOM_IN, 200), Some(200));
        assert_eq!(next(ZOOM_OUT, 50), Some(50));
        assert_eq!(next(ACTUAL_SIZE, 175), Some(100));
        assert_eq!(next("change-trust", 175), None);
    }

    #[test]
    fn stores_the_level_and_survives_a_broken_file() {
        let folder = std::env::temp_dir().join(format!("historian-zoom-{}", std::process::id()));
        let file = folder.join("config/zoom.json");
        let level = || *Zoom::load(file.clone()).percent.lock().unwrap();
        let missing = level();
        Zoom::load(file.clone()).set(125).unwrap();
        let stored = level();
        std::fs::write(&file, "100000").unwrap();
        let unknown = level();
        std::fs::write(&file, "[").unwrap();
        let broken = level();
        std::fs::remove_dir_all(folder).unwrap();
        assert_eq!((missing, stored, unknown, broken), (100, 125, 100, 100));
    }
}
