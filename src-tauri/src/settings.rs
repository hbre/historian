//! The settings of the app: a file that the host window reads and writes. Their meaning is known to
//! `src/app/settings.ts`; only the color theme is applied here, for all windows and their frames.

use std::path::PathBuf;

use serde_json::{Map, Value};
#[cfg(target_os = "linux")]
use tauri::Manager;
use tauri::{AppHandle, State, Theme};

use crate::files::replace_file;
use crate::texts::{fill, set_language};

pub struct SettingsFile(pub PathBuf);

impl SettingsFile {
    /// An unreadable file counts as empty: every setting has its default.
    pub fn read(&self) -> Map<String, Value> {
        std::fs::read(&self.0)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default()
    }

    fn write(&self, settings: &Map<String, Value>) -> Result<(), String> {
        serde_json::to_vec_pretty(settings)
            .map_err(std::io::Error::from)
            .and_then(|data| replace_file(&self.0, &data))
            .map_err(|error| {
                fill(
                    "native.settings.notStored",
                    &[("reason", &error.to_string())],
                )
            })
    }
}

/// `None`: as the system.
fn theme(settings: &Map<String, Value>) -> Option<Theme> {
    match settings.get("theme").and_then(Value::as_str) {
        Some("light") => Some(Theme::Light),
        Some("dark") => Some(Theme::Dark),
        _ => None,
    }
}

/// The pages follow by `prefers-color-scheme`.
pub fn apply_theme(app: &AppHandle, settings: &Map<String, Value>) {
    app.set_theme(theme(settings));
}

/// A chosen language, for the time before the host window names it. `auto` needs WebKit, which knows
/// the language of the system.
pub fn apply_language(settings: &Map<String, Value>) {
    if let Some(language) = settings.get("language").and_then(Value::as_str) {
        set_language(language);
    }
}

/// GTK has one theme for the whole app, and it goes back to that of the system with every new
/// window without a theme of its own and with every change of the system.
#[cfg(target_os = "linux")]
pub fn keep_theme(app: &AppHandle, now: Option<Theme>) {
    let chosen = theme(&app.state::<SettingsFile>().read());
    if chosen.is_some() && chosen != now {
        app.set_theme(chosen);
    }
}

#[tauri::command]
pub fn settings_get(file: State<'_, SettingsFile>) -> Map<String, Value> {
    file.read()
}

#[tauri::command]
pub fn settings_set(
    app: AppHandle,
    file: State<'_, SettingsFile>,
    settings: Map<String, Value>,
) -> Result<(), String> {
    apply_theme(&app, &settings);
    file.write(&settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn object(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn stores_the_settings_and_survives_a_broken_file() {
        let folder =
            std::env::temp_dir().join(format!("historian-settings-{}", std::process::id()));
        let file = SettingsFile(folder.join("config/settings.json"));
        assert!(file.read().is_empty());
        let settings = object(json!({ "theme": "dark", "fontSize": 14 }));
        file.write(&settings).unwrap();
        let stored = file.read();
        std::fs::write(&file.0, "[").unwrap();
        let broken = file.read();
        std::fs::remove_dir_all(folder).unwrap();
        assert_eq!(stored, settings);
        assert!(broken.is_empty());
    }

    #[test]
    fn knows_the_themes() {
        assert_eq!(
            theme(&object(json!({ "theme": "dark" }))),
            Some(Theme::Dark)
        );
        assert_eq!(
            theme(&object(json!({ "theme": "light" }))),
            Some(Theme::Light)
        );
        assert_eq!(theme(&object(json!({ "theme": "system" }))), None);
        assert_eq!(theme(&object(json!({ "theme": 1 }))), None);
    }
}
