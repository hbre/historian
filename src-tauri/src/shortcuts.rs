//! The keys of our menu items on Windows. The keyboard input of a page goes to a process of
//! WebView2, so the menu never sees it; WebView2 reports it here. If the focus is not in the page,
//! the menu handles the keys itself.

use tauri::{Manager, WebviewWindow};
use webview2_com::AcceleratorKeyPressedEventHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, VIRTUAL_KEY, VK_0, VK_ADD, VK_CONTROL, VK_MENU, VK_NUMPAD0, VK_O, VK_OEM_COMMA,
    VK_OEM_MINUS, VK_OEM_PLUS, VK_SUBTRACT,
};

use crate::menu::{OPEN, SETTINGS};
use crate::{on_menu_item, zoom};

/// The menu item for a key that is pressed together with Ctrl (Shift does not matter: on some
/// keyboards "+" needs it).
fn menu_item(key: VIRTUAL_KEY) -> Option<&'static str> {
    match key {
        VK_OEM_PLUS | VK_ADD => Some(zoom::ZOOM_IN),
        VK_OEM_MINUS | VK_SUBTRACT => Some(zoom::ZOOM_OUT),
        VK_0 | VK_NUMPAD0 => Some(zoom::ACTUAL_SIZE),
        VK_OEM_COMMA => Some(SETTINGS),
        VK_O => Some(OPEN),
        _ => None,
    }
}

fn is_down(key: VIRTUAL_KEY) -> bool {
    // SAFETY: no memory is involved. The highest bit says that the key is down.
    unsafe { GetKeyState(key.into()) < 0 }
}

pub fn listen(window: &WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    window.with_webview(move |webview| {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, event| {
            let Some(event) = event else { return Ok(()) };
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
            let mut key = 0;
            // SAFETY: the pointers are valid during the calls.
            unsafe {
                event.KeyEventKind(&mut kind)?;
                event.VirtualKey(&mut key)?;
            }
            // Ctrl with Alt is AltGr, which types a character.
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                || !is_down(VK_CONTROL)
                || is_down(VK_MENU)
            {
                return Ok(());
            }
            if let Some(item) = VIRTUAL_KEY::try_from(key).ok().and_then(menu_item) {
                // SAFETY: as above.
                unsafe { event.SetHandled(true)? };
                // Not inside of the event: WebView2 must not be called again before it has ended.
                // On the main thread, so that one item runs after the other, as from the menu.
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || on_menu_item(&handle, item));
                });
            }
            Ok(())
        }));
        let mut token = 0;
        // SAFETY: the controller lives as long as the window; it keeps the handler.
        let added = unsafe {
            webview
                .controller()
                .add_AcceleratorKeyPressed(&handler, &mut token)
        };
        if let Err(error) = added {
            eprintln!("historian: no keys for the menu: {error}");
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_keys_of_the_menu() {
        assert_eq!(menu_item(VK_OEM_PLUS), Some(zoom::ZOOM_IN));
        assert_eq!(menu_item(VK_SUBTRACT), Some(zoom::ZOOM_OUT));
        assert_eq!(menu_item(VK_0), Some(zoom::ACTUAL_SIZE));
        assert_eq!(menu_item(VK_OEM_COMMA), Some(SETTINGS));
        assert_eq!(menu_item(b'C'.into()), None);
    }
}
