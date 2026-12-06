//! Typed values from frontmatter for sorting search results.

use std::cmp::Ordering;

use crate::vault::NoteEntry;

/// Frontmatter names Obsidian users commonly use for the creation date.
const CREATED_KEYS: &[&str] = &[
    "created", "created_at", "creation_date", "date created", "date_created",
    "erstellt", "erstellt am", "erstellt_am", "erstelldatum", "datum", "date",
];
/// … and for the last modification.
const MODIFIED_KEYS: &[&str] = &[
    "modified", "updated", "updated_at", "last_modified", "last modified", "date modified",
    "date_modified", "geändert", "geändert am", "geaendert", "zuletzt bearbeitet",
    "bearbeitet", "aktualisiert",
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum FieldKind {
    Date,
    Number,
    Boolean,
    Text,
}

impl FieldKind {
    pub fn as_str(self) -> &'static str {
        match self {
            FieldKind::Date => "date",
            FieldKind::Number => "number",
            FieldKind::Boolean => "boolean",
            FieldKind::Text => "text",
        }
    }
}

/// Unix seconds; date-only and zone-less values count as UTC (fine for ordering).
pub fn parse_date(value: &str) -> Option<i64> {
    use chrono::{DateTime, NaiveDate, NaiveDateTime};
    let v = value.trim();
    if let Ok(dt) = DateTime::parse_from_rfc3339(v) {
        return Some(dt.timestamp());
    }
    for fmt in ["%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%d.%m.%Y %H:%M"] {
        if let Ok(dt) = NaiveDateTime::parse_from_str(v, fmt) {
            return Some(dt.and_utc().timestamp());
        }
    }
    for fmt in ["%Y-%m-%d", "%d.%m.%Y"] {
        if let Ok(d) = NaiveDate::parse_from_str(v, fmt) {
            return Some(d.and_hms_opt(0, 0, 0)?.and_utc().timestamp());
        }
    }
    None
}

pub fn parse_number(value: &str) -> Option<f64> {
    let v = value.trim();
    if v.is_empty() {
        return None;
    }
    v.replace(',', ".").parse::<f64>().ok().filter(|n| n.is_finite())
}

pub fn parse_bool(value: &str) -> Option<bool> {
    match value.trim().to_lowercase().as_str() {
        "true" | "yes" | "ja" => Some(true),
        "false" | "no" | "nein" => Some(false),
        _ => None,
    }
}

/// The most specific type all non-empty values share.
pub fn detect_kind<'a>(values: impl Iterator<Item = &'a str>) -> FieldKind {
    let values: Vec<&str> = values.map(str::trim).filter(|v| !v.is_empty()).collect();
    if values.is_empty() {
        FieldKind::Text
    } else if values.iter().all(|v| parse_date(v).is_some()) {
        FieldKind::Date
    } else if values.iter().all(|v| parse_number(v).is_some()) {
        FieldKind::Number
    } else if values.iter().all(|v| parse_bool(v).is_some()) {
        FieldKind::Boolean
    } else {
        FieldKind::Text
    }
}

pub fn field_value<'a>(note: &'a NoteEntry, key: &str) -> Option<&'a str> {
    let key = key.to_lowercase();
    note.frontmatter
        .iter()
        .find(|(k, _)| k.to_lowercase() == key)
        .map(|(_, v)| v.as_str())
        .filter(|v| !v.trim().is_empty())
}

fn first_date(note: &NoteEntry, keys: &[&str]) -> Option<i64> {
    keys.iter().find_map(|k| field_value(note, k).and_then(parse_date))
}

/// Frontmatter date if present, otherwise the file's own timestamp.
pub fn created_at(note: &NoteEntry) -> Option<i64> {
    first_date(note, CREATED_KEYS).or(note.file_created).or(note.file_modified)
}

pub fn modified_at(note: &NoteEntry) -> Option<i64> {
    first_date(note, MODIFIED_KEYS).or(note.file_modified)
}

/// Sort key that compares German text sensibly (ä next to a, ß as ss).
pub fn text_key(value: &str) -> String {
    value
        .to_lowercase()
        .replace('ä', "a")
        .replace('ö', "o")
        .replace('ü', "u")
        .replace('ß', "ss")
}

#[derive(Debug, Clone, PartialEq)]
pub enum SortValue {
    Int(i64),
    Float(f64),
    Text(String),
}

impl SortValue {
    fn compare(&self, other: &Self) -> Ordering {
        match (self, other) {
            (SortValue::Int(a), SortValue::Int(b)) => a.cmp(b),
            (SortValue::Float(a), SortValue::Float(b)) => a.total_cmp(b),
            (SortValue::Text(a), SortValue::Text(b)) => a.cmp(b),
            _ => Ordering::Equal,
        }
    }
}

/// Typed sort value of a frontmatter field; `None` when missing or not of `kind`.
pub fn field_sort_value(note: &NoteEntry, key: &str, kind: FieldKind) -> Option<SortValue> {
    sort_value_of(field_value(note, key)?, kind)
}

/// Typed sort value of a raw value; `None` when empty or not of `kind`.
pub fn sort_value_of(v: &str, kind: FieldKind) -> Option<SortValue> {
    if v.trim().is_empty() {
        return None;
    }
    match kind {
        FieldKind::Date => parse_date(v).map(SortValue::Int),
        FieldKind::Number => parse_number(v).map(SortValue::Float),
        FieldKind::Boolean => parse_bool(v).map(|b| SortValue::Int(b as i64)),
        FieldKind::Text => Some(SortValue::Text(text_key(v))),
    }
}

/// Missing values always go last, whatever the direction.
pub fn compare(a: &Option<SortValue>, b: &Option<SortValue>, descending: bool) -> Ordering {
    match (a, b) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => {
            let o = x.compare(y);
            if descending { o.reverse() } else { o }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_date_formats() {
        let d = parse_date("2026-10-21").unwrap();
        assert_eq!(parse_date("21.10.2026"), Some(d));
        assert_eq!(parse_date("2026-10-21 17:09").unwrap(), d + 17 * 3600 + 9 * 60);
        assert!(parse_date("2026-10-21T17:09:00+02:00").is_some());
        assert_eq!(parse_date("Statisch"), None);
    }

    #[test]
    fn detects_field_kinds() {
        assert_eq!(detect_kind(["2026-10-21 17:09", "2025-01-02"].into_iter()), FieldKind::Date);
        assert_eq!(detect_kind(["3", "4,5"].into_iter()), FieldKind::Number);
        assert_eq!(detect_kind(["true", "False"].into_iter()), FieldKind::Boolean);
        assert_eq!(detect_kind(["Statisch", "3"].into_iter()), FieldKind::Text);
    }

    #[test]
    fn missing_values_sort_last_in_both_directions() {
        let one = Some(SortValue::Int(1));
        assert_eq!(compare(&None, &one, false), Ordering::Greater);
        assert_eq!(compare(&None, &one, true), Ordering::Greater);
        assert_eq!(compare(&Some(SortValue::Int(2)), &one, true), Ordering::Less);
        assert!(text_key("Äpfel") < text_key("Birnen"));
    }
}
