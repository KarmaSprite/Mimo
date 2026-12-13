use deskplan_core::{interpret, CandidateIntent, CourseOccurrence, CourseRange, CourseStatus};
use deskplan_storage::courses::{Class, Instance};
use deskplan_storage::Store;
use serde_json::{json, Value};
use tempfile::tempdir;

const ACCEPTANCE: &str = include_str!("../../../examples/acceptance.json");

fn fixture() -> (CourseRange, i64, i64) {
    let data: Value = serde_json::from_str(ACCEPTANCE).unwrap();
    let occurrences: Vec<CourseOccurrence> =
        serde_json::from_value(data["fixed_events"].clone()).unwrap();
    let start = occurrences.iter().map(|c| c.start).min().unwrap();
    let end = occurrences.iter().map(|c| c.end).max().unwrap();
    (
        CourseRange {
            status: CourseStatus::Fresh,
            updated_at: Some(start),
            occurrences,
        },
        start.timestamp_millis(),
        end.timestamp_millis(),
    )
}

fn instance(store: &Store, id: &str) -> Instance {
    store
        .courses()
        .unwrap()
        .into_iter()
        .find(|c| c.id == id)
        .unwrap()
}

fn apply(store: &mut Store, course: &Instance, value: Option<&Class>) -> String {
    let version = store.plan_version().unwrap();
    store
        .change_course(version, &course.id, course.rev, value)
        .unwrap()
}

#[test]
fn m06_cancel_and_undo_only_the_first_occurrence() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let (fixture, start, end) = fixture();
    store.sync_courses(start, end, &fixture).unwrap();
    let first = instance(&store, "A1");
    let next = instance(&store, "A2");
    let undo = apply(&mut store, &first, None);
    assert!(instance(&store, "A1").cancelled);
    assert_eq!(instance(&store, "A2"), next);

    drop(store);
    let mut store = Store::open(root.path()).unwrap();
    store.undo_course(&undo).unwrap();
    let restored = instance(&store, "A1");
    assert_eq!(restored.value, first.value);
    assert!(!restored.cancelled);
    assert!(restored.rev > first.rev);
    assert_eq!(instance(&store, "A2"), next);
    assert_eq!(store.undo_course(&undo), Err("stale_revision".into()));
}

#[test]
fn m11_older_room_undo_is_stale_and_latest_undo_restores_reminder() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let (fixture, start, end) = fixture();
    store.sync_courses(start, end, &fixture).unwrap();
    let first = instance(&store, "A1");
    let room_302 = Class {
        room: Some("实训楼302".into()),
        reminder_min: Some(30),
        ..first.value.clone()
    };
    let old = apply(&mut store, &first, Some(&room_302));
    let changed = instance(&store, "A1");
    let room_405 = Class {
        room: Some("实训楼405".into()),
        reminder_min: Some(5),
        ..changed.value.clone()
    };
    let latest = apply(&mut store, &changed, Some(&room_405));
    assert_eq!(store.undo_course(&old), Err("stale_revision".into()));
    assert_eq!(instance(&store, "A1").value, room_405);

    store.undo_course(&latest).unwrap();
    assert_eq!(instance(&store, "A1").value, room_302);
    assert_eq!(store.undo_course(&old), Err("stale_revision".into()));
}

#[test]
fn m42_repeated_sync_is_stable_and_base_change_retains_exception_for_review_offline() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let (mut fixture, start, end) = fixture();
    store.sync_courses(start, end, &fixture).unwrap();
    let first = instance(&store, "A1");
    let next = instance(&store, "A2");
    let local = Class {
        room: Some("实训楼302".into()),
        reminder_min: Some(15),
        ..first.value.clone()
    };
    let old = apply(&mut store, &first, Some(&local));
    let saved = store.courses().unwrap();
    let version = store.plan_version().unwrap();
    for _ in 0..2 {
        store.sync_courses(start, end, &fixture).unwrap();
        assert_eq!(store.courses().unwrap(), saved);
        assert_eq!(store.plan_version().unwrap(), version);
    }

    let upstream = fixture
        .occurrences
        .iter_mut()
        .find(|c| c.id == "A1")
        .unwrap();
    let duration = upstream.end - upstream.start;
    upstream.start += duration;
    upstream.end += duration;
    fixture.updated_at = Some(upstream.start);
    store.sync_courses(start, end, &fixture).unwrap();
    let changed = instance(&store, "A1");
    assert!(changed.review);
    assert_eq!(changed.value, local);
    assert_eq!(instance(&store, "A2"), next);
    assert_eq!(store.undo_course(&old), Err("stale_revision".into()));

    let cached = store.courses().unwrap();
    let version = store.plan_version().unwrap();
    for status in [
        CourseStatus::Stale,
        CourseStatus::Absent,
        CourseStatus::Sample,
    ] {
        let unavailable = CourseRange {
            status,
            updated_at: None,
            occurrences: vec![],
        };
        assert_eq!(
            store.sync_courses(start, end, &unavailable),
            Err("course_unavailable".into())
        );
        assert_eq!(store.plan_version().unwrap(), version);
    }
    drop(store);
    let store = Store::open(root.path()).unwrap();
    assert_eq!(store.courses().unwrap(), cached);
}

#[test]
fn period_only_input_requires_explicit_times() {
    let (fixture, start, _) = fixture();
    let course = &fixture.occurrences[0];
    let data: Value = serde_json::from_str(ACCEPTANCE).unwrap();
    let case = data["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "M05")
        .unwrap();
    let input = case["action_or_input"].as_str().unwrap();
    let preview = interpret::local(input, course.start.date_naive(), start, false);
    let moved = preview
        .items
        .iter()
        .find(|p| p.intent == CandidateIntent::Change)
        .unwrap();
    assert_eq!((moved.start_ms, moved.end_ms), (None, None));
    assert!(moved
        .issues
        .iter()
        .any(|issue| issue == "节次时间需要本地课表映射"));

    let unmapped = json!({"id": "A1", "title": course.title, "periods": [5, 6]});
    assert!(serde_json::from_value::<CourseOccurrence>(unmapped).is_err());
}

#[test]
fn imported_range_uses_original_placement_and_rechecks_preview_inside_the_transaction() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let mut other = Store::open(root.path()).unwrap();
    let (mut fixture, start, end) = fixture();
    store
        .sync_courses_at(start, end, &fixture, store.plan_version().unwrap())
        .unwrap();
    let a = instance(&store, "A1");
    let in_range = store.course_sources(start, end).unwrap();
    let version = store.plan_version().unwrap();
    let moved = Class {
        start_ms: end + 1,
        end_ms: end + 5,
        ..a.value.clone()
    };
    apply(&mut other, &a, Some(&moved));
    assert_eq!(store.course_sources(start, end).unwrap(), in_range);
    assert!(store.course_sources(end, end + 10).unwrap().is_empty());
    fixture.occurrences.retain(|c| c.id != "A1");
    assert_eq!(
        store.sync_courses_at(start, end, &fixture, version),
        Err("stale_revision".into())
    );
    assert_eq!(instance(&store, "A1").value, moved);
    let version = store.plan_version().unwrap();
    store
        .sync_courses_at(start, end, &fixture, version)
        .unwrap();
    assert!(instance(&store, "A1").review);
    assert!(!store
        .course_sources(start, end)
        .unwrap()
        .contains(&"A1".to_owned()));
    let version = store.plan_version().unwrap();
    fixture.occurrences.clear();
    assert_eq!(
        store.sync_courses_at(start, end, &fixture, version),
        Err("invalid_input".into())
    );
    assert_eq!(store.plan_version().unwrap(), version);
}
