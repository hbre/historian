//! The texts of the menu bar, the native dialogs and the errors of this process. They come from the
//! catalog of the interface (`src/shared/l10n/`, keys `native.*`); `src/app/buildPages.ts` writes
//! them into a file at build time. The host window names the language.

use std::collections::HashMap;
use std::sync::{LazyLock, RwLock};

const ENGLISH: &str = "en";

/// Texts by language and key; every language has every key.
static TEXTS: LazyLock<HashMap<String, HashMap<String, String>>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../dist-app/native.json")).expect("native.json is valid")
});

static LANGUAGE: RwLock<&str> = RwLock::new(ENGLISH);

fn known(language: &str) -> &'static str {
    TEXTS
        .get_key_value(language)
        .map_or(ENGLISH, |(language, _)| language)
}

/// Sets the language of all texts from now on, English if there are no texts for it. Returns
/// whether that changed anything.
pub fn set_language(language: &str) -> bool {
    let language = known(language);
    std::mem::replace(&mut *LANGUAGE.write().unwrap(), language) != language
}

pub fn language() -> &'static str {
    *LANGUAGE.read().unwrap()
}

/// A text without placeholders. `test/unit/appPages.test.ts` checks that the keys exist.
pub fn text(key: &'static str) -> &'static str {
    text_in(language(), key)
}

fn text_in(language: &str, key: &'static str) -> &'static str {
    TEXTS[known(language)].get(key).map_or(key, String::as_str)
}

/// A text with a value for each placeholder `{name}`.
pub fn fill(key: &'static str, values: &[(&str, &str)]) -> String {
    insert(text(key), values)
}

/// In one pass: a value may itself look like a placeholder.
fn insert(text: &str, values: &[(&str, &str)]) -> String {
    let mut result = String::new();
    let mut rest = text;
    while let Some((before, name, after)) = placeholder(rest) {
        result.push_str(before);
        if let Some((_, value)) = values.iter().find(|(known, _)| *known == name) {
            result.push_str(value);
        }
        rest = after;
    }
    result + rest
}

/// Splits at the first placeholder: the text before it, its name and the text after it.
fn placeholder(text: &str) -> Option<(&str, &str, &str)> {
    let (before, rest) = text.split_once('{')?;
    let (name, after) = rest.split_once('}')?;
    Some((before, name, after))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_english_for_an_unknown_language() {
        assert_eq!(text_in("en", "native.trust.yes"), "Trust");
        assert_eq!(text_in("de", "native.trust.yes"), "Vertrauen");
        assert_eq!(text_in("xx", "native.trust.yes"), "Trust");
        assert_eq!(known("de"), "de");
        assert_eq!(known("../de"), "en");
    }

    #[test]
    fn the_answers_about_trust_differ_in_every_language() {
        // The dialog plugin compares the pressed button by its label.
        for language in TEXTS.keys() {
            let [yes, no] =
                ["native.trust.yes", "native.trust.no"].map(|key| text_in(language, key));
            assert!(!yes.is_empty() && !no.is_empty() && yes != no, "{language}");
        }
    }

    #[test]
    fn inserts_values_literally() {
        let values = [("path", "{reason} {path} %s"), ("reason", "no")];
        assert_eq!(
            insert("\"{path}\": {reason}.", &values),
            "\"{reason} {path} %s\": no."
        );
        assert_eq!(insert("nothing to do", &values), "nothing to do");
    }
}
