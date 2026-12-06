use serde::{de::DeserializeOwned, Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct Canvas {
    #[serde(default)]
    pub nodes: Vec<CanvasNode>,
    #[serde(default)]
    pub edges: Vec<CanvasEdge>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CanvasNode {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// Heading or block inside `file`, e.g. `#Tabelle`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subpath: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Group background image (vault path).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    /// `cover`, `ratio` or `repeat`.
    #[serde(rename = "backgroundStyle", skip_serializing_if = "Option::is_none")]
    pub background_style: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CanvasEdge {
    pub id: String,
    #[serde(rename = "fromNode")]
    pub from_node: String,
    #[serde(rename = "toNode")]
    pub to_node: String,
    #[serde(rename = "fromSide", skip_serializing_if = "Option::is_none")]
    pub from_side: Option<String>,
    #[serde(rename = "toSide", skip_serializing_if = "Option::is_none")]
    pub to_side: Option<String>,
    #[serde(rename = "fromEnd", skip_serializing_if = "Option::is_none")]
    pub from_end: Option<String>,
    #[serde(rename = "toEnd", skip_serializing_if = "Option::is_none")]
    pub to_end: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// Parses a JSON Canvas file leniently like Obsidian: an empty file is an empty
/// canvas, missing `nodes`/`edges` count as empty and a single malformed node or
/// edge is skipped instead of discarding the whole canvas.
pub fn parse_canvas(json: &str) -> anyhow::Result<Canvas> {
    if json.trim().is_empty() {
        return Ok(Canvas::default());
    }
    let raw: serde_json::Value = serde_json::from_str(json)?;
    Ok(Canvas { nodes: lenient_list(&raw, "nodes"), edges: lenient_list(&raw, "edges") })
}

fn lenient_list<T: DeserializeOwned>(raw: &serde_json::Value, key: &str) -> Vec<T> {
    raw.get(key)
        .and_then(|v| v.as_array())
        .map(|items| {
            items.iter()
                .filter_map(|item| match serde_json::from_value(item.clone()) {
                    Ok(v) => Some(v),
                    Err(e) => {
                        tracing::debug!("Skipping malformed canvas {key} entry: {e}");
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_and_partial_canvases() {
        assert!(parse_canvas("").unwrap().nodes.is_empty());
        assert!(parse_canvas("{}").unwrap().edges.is_empty());
        let c = parse_canvas(r#"{"nodes":[{"id":"t","type":"text","text":"a","x":0,"y":0,"width":1,"height":1}]}"#).unwrap();
        assert_eq!(c.nodes.len(), 1);
        assert!(c.edges.is_empty());
    }

    #[test]
    fn malformed_entries_are_skipped() {
        let c = parse_canvas(r#"{"nodes":[
            {"id":"ok","type":"text","x":0,"y":0,"width":1,"height":1},
            {"id":"bad","type":"text","x":"abc","y":0,"width":1,"height":1}
        ],"edges":[{"id":"e"},{"id":"e2","fromNode":"ok","toNode":"ok"}]}"#).unwrap();
        assert_eq!(c.nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), ["ok"]);
        assert_eq!(c.edges.len(), 1);
    }

    #[test]
    fn invalid_json_is_an_error() {
        assert!(parse_canvas("{nodes").is_err());
    }
}
