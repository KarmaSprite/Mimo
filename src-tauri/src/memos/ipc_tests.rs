use super::*;
use serde_json::{json, Value};
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY},
    webview::InvokeRequest,
    WebviewWindowBuilder,
};

fn invoke(window: &WebviewWindow<MockRuntime>, command: &str, args: Value) -> Result<Value, Value> {
    get_ipc_response(
        window,
        InvokeRequest {
            cmd: command.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "http://tauri.localhost".parse().unwrap(),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        },
    )
    .map(|response| response.deserialize::<Value>().unwrap())
}

#[test]
fn two_webviews_share_camel_case_commands_and_enforce_privacy() {
    let dir = tempfile::tempdir().unwrap();
    let app = mock_builder()
        .manage(MemoDb::new(Some(dir.path().to_path_buf())))
        .invoke_handler(tauri::generate_handler![
            memo_save,
            memo_list,
            memo_change,
            memo_get,
            memo_image
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let main = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let quick = WebviewWindowBuilder::new(&app, "quick", Default::default())
        .build()
        .unwrap();
    let png = STANDARD.encode(include_bytes!("../../icons/icon.png"));
    let text = "去图书馆";
    let create = json!({"input":{
        "id":null, "requestId":"quick-once","expectedRevision":null,
        "plain":text,"title":"","images":[png],
        "body":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":text}]}]}
    }});
    let first = invoke(&quick, "memo_save", create.clone()).unwrap();
    let id = first["id"].as_str().unwrap();
    assert_eq!(
        invoke(&quick, "memo_save", create.clone()).unwrap()["id"],
        id
    );
    let results = invoke(
        &main,
        "memo_list",
        json!({"scope":"active","query":"图书馆"}),
    )
    .unwrap();
    assert_eq!(results.as_array().unwrap().len(), 1);
    assert!(results[0]["body"].is_null());
    let image = json!({"noteId":id,"imageId":first["attachments"][0]["id"],"reveal":false});
    assert_eq!(invoke(&main, "memo_image", image.clone()).unwrap(), png);
    let mut edit = create["input"].clone();
    edit["id"] = json!(id);
    edit["requestId"] = json!("edit-main");
    edit["expectedRevision"] = json!(1);
    edit["title"] = json!("自习");
    edit["images"] = json!([]);
    assert_eq!(
        invoke(&main, "memo_save", json!({"input":edit})).unwrap()["rev"],
        2
    );
    edit["requestId"] = json!("stale-quick");
    assert_eq!(
        invoke(&quick, "memo_save", json!({"input":edit})).unwrap_err(),
        "stale_revision"
    );

    let mask = Change {
        id: id.into(),
        request_id: "protect".into(),
        action: "mask".into(),
        expected_revision: 2,
    };
    // Mock webviews are unfocused. A background window must never switch privacy off or on.
    assert_eq!(
        invoke(&quick, "memo_change", json!({"input":mask})).unwrap_err(),
        "masked"
    );
    app.state::<MemoDb>()
        .with(|store| store.change(mask))
        .unwrap();
    for window in [&main, &quick] {
        let protected = invoke(window, "memo_get", json!({"id":id,"reveal":true})).unwrap();
        assert_eq!(protected["masked"], true);
        assert_eq!(protected["title"], "");
        assert_eq!(protected["plain"], "");
        assert_eq!(protected["attachments"], json!([]));
        assert_eq!(
            invoke(window, "memo_image", image.clone()).unwrap_err(),
            "masked"
        );
        assert_eq!(
            invoke(
                window,
                "memo_list",
                json!({"scope":"active","query":"图书馆"})
            )
            .unwrap(),
            json!([])
        );
    }
}
