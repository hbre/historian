//! The menu bar, in the language of the interface. It is built again when the language changes. The
//! items of the system get texts as well: Tauri has only English ones.

use std::path::Path;

use tauri::menu::{
    AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Manager, WebviewWindow, Wry};

use crate::recent::Recent;
use crate::texts::text;
use crate::zoom;
use crate::{trust, views};

pub const CHANGE_TRUST: &str = "change-trust";
pub const SETTINGS: &str = "settings";
pub const CLOSE_WINDOW: &str = "close-window";
pub const QUIT: &str = "quit";
pub const OPEN: &str = "open";
pub const ADD_FAVORITE: &str = "add-favorite";
pub const REMOVE_FAVORITE: &str = "remove-favorite";
/// Followed by the path of the repository.
pub const OPEN_PREFIX: &str = "open:";

/// Only macOS has a menu of the app; elsewhere its items are in other menus.
const MACOS: bool = cfg!(target_os = "macos");
/// With GTK, Tauri has no function for "Close Window", "Quit", "Minimize" and "Maximize": the items
/// would be there, but always disabled. The first two are our own, the window manager does the rest.
const LINUX: bool = cfg!(target_os = "linux");

fn about(app: &AppHandle) -> tauri::Result<PredefinedMenuItem<Wry>> {
    let package = app.package_info();
    let metadata = AboutMetadata {
        name: Some(package.name.clone()),
        version: Some(package.version.to_string()),
        ..Default::default()
    };
    PredefinedMenuItem::about(app, Some(text("native.menu.about")), Some(metadata))
}

/// The path as a label: short for the folder of the user, "&" would mark a key.
fn label(app: &AppHandle, repo: &Path) -> String {
    let home = app.path().home_dir().ok();
    let short = match home.and_then(|home| repo.strip_prefix(home).ok()) {
        Some(rest) => Path::new("~").join(rest),
        None => repo.to_owned(),
    };
    trust::printable(&short).replace('&', "&&")
}

/// The favorites, then the last repositories.
fn recent(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let lists = app.state::<Recent>().shown();
    let empty = lists.favorites.is_empty() && lists.recent.is_empty();
    let menu = Submenu::new(app, text("native.menu.openRecent"), !empty)?;
    for (index, repos) in [lists.favorites, lists.recent].iter().enumerate() {
        if index > 0 && !repos.is_empty() && !menu.items()?.is_empty() {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        for repo in repos {
            let id = format!("{OPEN_PREFIX}{}", repo.to_string_lossy());
            menu.append(&MenuItem::with_id(
                app,
                id,
                label(app, repo),
                true,
                None::<&str>,
            )?)?;
        }
    }
    Ok(menu)
}

fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let separator = || PredefinedMenuItem::separator(app);
    let submenu = |key| Submenu::new(app, text(key), true);
    let item = |id, key, keys: Option<&str>| MenuItem::with_id(app, id, text(key), true, keys);
    let close_window =
        || PredefinedMenuItem::close_window(app, Some(text("native.menu.closeWindow")));
    let quit = PredefinedMenuItem::quit(app, Some(text("native.menu.quit")))?;
    let settings = item(SETTINGS, "native.menu.settings", Some("CmdOrCtrl+,"))?;

    let menu = Menu::new(app)?;
    if MACOS {
        menu.append(&Submenu::with_items(
            app,
            "Historian",
            true,
            &[
                &about(app)?,
                &separator()?,
                &settings,
                &separator()?,
                &PredefinedMenuItem::services(app, Some(text("native.menu.services")))?,
                &separator()?,
                &PredefinedMenuItem::hide(app, Some(text("native.menu.hide")))?,
                &PredefinedMenuItem::hide_others(app, Some(text("native.menu.hideOthers")))?,
                &separator()?,
                &quit,
            ],
        )?)?;
    }

    let file = submenu("native.menu.file")?;
    file.append_items(&[
        &item(OPEN, "native.menu.open", Some("CmdOrCtrl+O"))?,
        &recent(app)?,
        &item(ADD_FAVORITE, "native.menu.addFavorite", None)?,
        &item(REMOVE_FAVORITE, "native.menu.removeFavorite", None)?,
        &separator()?,
    ])?;
    if LINUX {
        file.append_items(&[
            &item(CLOSE_WINDOW, "native.menu.closeWindow", Some("Ctrl+W"))?,
            &item(QUIT, "native.menu.quit", Some("Ctrl+Q"))?,
        ])?;
    } else {
        file.append(&close_window()?)?;
        if !MACOS {
            file.append(&quit)?;
        }
    }
    menu.append(&file)?;

    menu.append(&Submenu::with_items(
        app,
        text("native.menu.edit"),
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(text("native.menu.undo")))?,
            &PredefinedMenuItem::redo(app, Some(text("native.menu.redo")))?,
            &separator()?,
            &PredefinedMenuItem::cut(app, Some(text("native.menu.cut")))?,
            &PredefinedMenuItem::copy(app, Some(text("native.menu.copy")))?,
            &PredefinedMenuItem::paste(app, Some(text("native.menu.paste")))?,
            &PredefinedMenuItem::select_all(app, Some(text("native.menu.selectAll")))?,
        ],
    )?)?;

    let zoom = |id, key, keys| item(id, key, Some(keys));
    let view = submenu("native.menu.view")?;
    view.append_items(&[
        &zoom(zoom::ACTUAL_SIZE, "native.menu.actualSize", "CmdOrCtrl+0")?,
        &zoom(zoom::ZOOM_IN, "native.menu.zoomIn", zoom::ZOOM_IN_KEY)?,
        &zoom(zoom::ZOOM_OUT, "native.menu.zoomOut", "CmdOrCtrl+-")?,
    ])?;
    if MACOS {
        view.append_items(&[
            &separator()?,
            &PredefinedMenuItem::fullscreen(app, Some(text("native.menu.fullScreen")))?,
        ])?;
    }
    menu.append(&view)?;

    // What is about the repository of the front window.
    let repository = submenu("native.menu.repository")?;
    repository.append(&item(CHANGE_TRUST, "native.menu.changeTrust", None)?)?;
    if !MACOS {
        repository.append_items(&[&separator()?, &settings])?;
        menu.append(&repository)?;
    }

    // By their IDs, Tauri tells macOS which menus list the windows and have the search field.
    if !LINUX {
        menu.append(&Submenu::with_id_and_items(
            app,
            WINDOW_SUBMENU_ID,
            text("native.menu.window"),
            true,
            &[
                &PredefinedMenuItem::minimize(app, Some(text("native.menu.minimize")))?,
                &PredefinedMenuItem::maximize(app, Some(text("native.menu.maximize")))?,
                &separator()?,
                &close_window()?,
            ],
        )?)?;
    }
    let help = Submenu::with_id(app, HELP_SUBMENU_ID, text("native.menu.help"), true)?;
    if !MACOS {
        help.append(&about(app)?)?;
    }
    menu.append(&help)?;
    // Elsewhere before "Window" and "Help", which stay at the end.
    if MACOS {
        menu.append(&repository)?;
    }
    Ok(menu)
}

/// Shows the menu bar in the current language.
pub fn show(app: &AppHandle) -> tauri::Result<()> {
    let menu = build(app)?;
    #[cfg(feature = "probe")]
    crate::probe_native("menu", || labels(&menu.items().unwrap_or_default()).into());
    app.set_menu(menu)?;
    // The new menu bar was put into every window.
    match app.get_webview_window(views::SETTINGS) {
        Some(window) => remove(&window),
        None => Ok(()),
    }
}

/// A dialog has no menu bar. On macOS it belongs to the app and not to a window, so it stays.
pub fn remove(window: &WebviewWindow) -> tauri::Result<()> {
    if !MACOS {
        window.remove_menu()?;
    }
    Ok(())
}

/// "Menu > Entry" for every entry that is no separator, for the tests.
#[cfg(feature = "probe")]
fn labels(items: &[tauri::menu::MenuItemKind<Wry>]) -> Vec<String> {
    use tauri::menu::MenuItemKind::{MenuItem, Predefined, Submenu};
    items
        .iter()
        .flat_map(|item| match item {
            Submenu(menu) => {
                let title = menu.text().unwrap_or_default();
                let entries = labels(&menu.items().unwrap_or_default());
                let entries = entries.iter().map(|entry| format!("{title} > {entry}"));
                std::iter::once(title.clone()).chain(entries).collect()
            }
            // The repositories differ from test to test.
            MenuItem(item) if item.id().as_ref().starts_with(OPEN_PREFIX) => vec![],
            MenuItem(item) => vec![item.text().unwrap_or_default()],
            Predefined(item) => vec![item.text().unwrap_or_default()],
            _ => vec![],
        })
        .filter(|label| !label.is_empty() && !label.ends_with("> "))
        .collect()
}
