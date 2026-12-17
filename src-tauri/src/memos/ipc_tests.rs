use super::*;
use serde_json::{json, Value};
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY},
    webview::InvokeRequest,
    WebviewWindowBuilder,
};

#[path = "schedule_ipc_tests.rs"]
mod schedule_ipc_tests;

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
fn g03_local_ipc_checks_dates_authorization_and_single_use_tickets() {
    use crate::understanding;
    let dir = tempfile::tempdir().unwrap();
    let app = mock_builder()
        .manage(MemoDb::new(Some(dir.path().to_path_buf())))
        .invoke_handler(tauri::generate_handler![
            memo_save,
            memo_get,
            understanding::read_policy,
            understanding::write_policy,
            understanding::interpret_preview,
            understanding::interpret_memo,
            understanding::confirm_suggestion,
            understanding::undo_suggestion
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let w = WebviewWindowBuilder::new(&app, "quick", Default::default())
        .build()
        .unwrap();
    let call = |command: &str, args: Value| invoke(&w, command, args);
    let policy = call("read_policy", json!({})).unwrap();
    assert_eq!(policy["mode"], "local");
    assert_eq!(policy["used"], 0);
    let local = json!({"input":{"mode":"local","dailyLimit":0,"follow":false,"autoAdd":false}});
    assert_eq!(
        call("write_policy", local.clone()).unwrap()["dailyLimit"],
        0
    );
    let text = "明天下午两点交作业。";
    let mut save = json!({"input":{
        "id":null, "requestId":"dated", "expectedRevision":null, "selected":true,
        "reference":"2026-02-30", "plain":text,"title":"","images":[],
        "body":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":text}]}]}
    }});
    assert_eq!(
        call("memo_save", save.clone()).unwrap_err(),
        "invalid_input"
    );
    save["input"]["reference"] = json!("2026-12-10");
    let memo = call("memo_save", save).unwrap();
    let id = &memo["id"];
    let reopened = call("memo_get", json!({"id":id,"reveal":false})).unwrap();
    assert_eq!(reopened["reference"], "2026-12-10");
    let mut analysis = json!({"input":{"id":id,"rev":1,"actionId":uuid::Uuid::new_v4().to_string(),
        "trigger":"organize","selected":false,"reference":"2026-12-14"}});
    assert_eq!(
        call("interpret_memo", analysis.clone()).unwrap_err(),
        "stale_revision"
    );
    analysis["input"]["reference"] = json!("");
    let interpret = || call("interpret_memo", analysis.clone()).unwrap()["items"][0].clone();
    let first = interpret();
    assert_eq!(first["value"]["day"], "2026-12-11");
    assert_eq!(first["value"]["evidence"], "明天下午两点交作业");
    let confirm = |item: &Value| call("confirm_suggestion", json!({"token":item["token"]}));
    call("write_policy", local).unwrap();
    assert_eq!(confirm(&first).unwrap_err(), "stale_revision");
    let item = interpret();
    let receipt = confirm(&item).unwrap();
    assert_eq!(confirm(&item).unwrap_err(), "stale_revision");
    let query = || {
        call(
            "interpret_preview",
            json!({"text":"我明天有什么","reference":"2026-12-10","selected":false}),
        )
        .unwrap()
    };
    assert_eq!(query()["results"][0]["sourceId"], *id);
    call("undo_suggestion", json!({"undoId":receipt["undoId"]})).unwrap();
    assert_eq!(query()["results"], json!([]));
    assert_eq!(call("read_policy", json!({})).unwrap()["used"], 0);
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
            activity_summary,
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
    assert_eq!(
        invoke(&quick, "activity_summary", json!({})).unwrap_err(),
        "main_only"
    );
    let stats = invoke(&main, "activity_summary", json!({})).unwrap();
    assert_eq!(stats["days"][0]["recorded"], 1);
    assert!(!stats.to_string().contains(text));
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
        "quick_inactive"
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
