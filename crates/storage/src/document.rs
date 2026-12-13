use serde_json::{Map, Value};

const BLOCKS: &[&str] = &[
    "paragraph",
    "heading",
    "bulletList",
    "orderedList",
    "taskList",
];
const INLINE: &[&str] = &["text", "hardBreak"];

pub(crate) fn validate(body: &Value) -> Result<(), String> {
    if node_type(body) == Some("doc") && valid_node(body, 0) {
        Ok(())
    } else {
        Err("invalid_input".into())
    }
}

fn node_type(node: &Value) -> Option<&str> {
    node.get("type").and_then(Value::as_str)
}

fn valid_node(node: &Value, depth: usize) -> bool {
    if depth >= 64 {
        return false;
    }
    let Some((object, kind)) = node.as_object().zip(node_type(node)) else {
        return false;
    };
    if !object.keys().all(|key| {
        matches!(
            key.as_str(),
            "type" | "attrs" | "content" | "text" | "marks"
        )
    }) {
        return false;
    }
    if let Some(attrs) = object.get("attrs") {
        if !attrs
            .as_object()
            .is_some_and(|attrs| valid_attributes(kind, attrs))
        {
            return false;
        }
    }
    if let Some(marks) = object.get("marks") {
        if !INLINE.contains(&kind)
            || !marks
                .as_array()
                .is_some_and(|marks| marks.iter().all(valid_mark))
        {
            return false;
        }
    }
    let content = match object.get("content") {
        Some(Value::Array(children)) => children.as_slice(),
        None => &[],
        _ => return false,
    };
    if kind == "text" {
        return content.is_empty()
            && object
                .get("text")
                .and_then(Value::as_str)
                .is_some_and(|text| !text.is_empty());
    }
    if object.contains_key("text") {
        return false;
    }
    let (allowed, has_minimum) = match kind {
        "doc" => (BLOCKS, !content.is_empty()),
        "paragraph" | "heading" => (INLINE, true),
        "bulletList" | "orderedList" => (["listItem"].as_slice(), !content.is_empty()),
        "taskList" => (["taskItem"].as_slice(), !content.is_empty()),
        "taskItem" | "listItem" => (
            BLOCKS,
            content.first().and_then(node_type) == Some("paragraph"),
        ),
        "hardBreak" => ([].as_slice(), content.is_empty()),
        _ => return false,
    };
    has_minimum
        && content.iter().all(|child| {
            node_type(child).is_some_and(|kind| allowed.contains(&kind))
                && valid_node(child, depth + 1)
        })
}

fn valid_attributes(kind: &str, attrs: &Map<String, Value>) -> bool {
    attrs.iter().all(|(key, value)| match (kind, key.as_str()) {
        ("heading", "level") => matches!(value.as_u64(), Some(2 | 3)),
        ("taskItem", "checked") => value.is_boolean(),
        ("orderedList", "start") => value
            .as_i64()
            .is_some_and(|start| i32::try_from(start).is_ok()),
        ("orderedList", "type") => {
            value.is_null() || matches!(value.as_str(), Some("1" | "a" | "A" | "i" | "I"))
        }
        _ => false,
    })
}

fn valid_mark(mark: &Value) -> bool {
    mark.as_object().is_some_and(|mark| mark.len() == 1)
        && matches!(node_type(mark), Some("bold" | "italic" | "strike"))
}
