use super::*;
use chrono::Timelike;

fn draft(rows: Vec<Course>, times: Vec<Period>) -> Draft {
    Draft {
        start_date: "2026-08-31".into(),
        max_week: 4,
        times,
        rows,
    }
}

fn period() -> Vec<Period> {
    vec![
        Period {
            node: 1,
            start_time: "08:00".into(),
            end_time: "08:45".into(),
        },
        Period {
            node: 2,
            start_time: "08:55".into(),
            end_time: "09:40".into(),
        },
    ]
}

fn course(weeks: Vec<Weeks>) -> Course {
    Course {
        title: "高数".into(),
        teacher: "老师".into(),
        room: "教室".into(),
        day: 1,
        start_node: 1,
        end_node: 2,
        weeks,
        start_time: String::new(),
        end_time: String::new(),
    }
}

#[test]
fn expands_odd_even_ranges_into_stable_shanghai_occurrences() {
    let result = expand(
        draft(
            vec![course(vec![
                Weeks {
                    start_week: 1,
                    end_week: 4,
                    parity: 0,
                },
                Weeks {
                    start_week: 1,
                    end_week: 4,
                    parity: 1,
                },
                Weeks {
                    start_week: 2,
                    end_week: 4,
                    parity: 2,
                },
            ])],
            period(),
        ),
        NaiveDate::from_ymd_opt(2026, 8, 31).unwrap(),
    )
    .unwrap();
    assert_eq!(result.len(), 4);
    let first = result.values().min_by_key(|row| row.start).unwrap();
    assert_eq!(first.start.to_rfc3339(), "2026-08-31T00:00:00+00:00");
    assert_eq!(first.end.to_rfc3339(), "2026-08-31T01:40:00+00:00");
    assert_eq!(first.periods, [1, 2]);
    assert_eq!(first.room.as_deref(), Some("教室 · 老师"));
    assert!(result.keys().all(|id| id.starts_with("local:")));
}

#[test]
fn rejects_missing_period_mapping_duplicate_and_impossible_parity() {
    let no_period = draft(
        vec![course(vec![Weeks {
            start_week: 1,
            end_week: 1,
            parity: 0,
        }])],
        vec![],
    );
    assert_eq!(
        expand(no_period, NaiveDate::from_ymd_opt(2026, 8, 31).unwrap()).unwrap_err(),
        "course_time"
    );
    let mut duplicate = draft(
        vec![
            course(vec![Weeks {
                start_week: 1,
                end_week: 1,
                parity: 0,
            }]),
            course(vec![Weeks {
                start_week: 1,
                end_week: 1,
                parity: 0,
            }]),
        ],
        period(),
    );
    duplicate.rows[1].room = "另一间教室".into();
    assert_eq!(
        expand(duplicate, NaiveDate::from_ymd_opt(2026, 8, 31).unwrap()).unwrap_err(),
        "course_duplicate"
    );
    let impossible = draft(
        vec![course(vec![Weeks {
            start_week: 1,
            end_week: 1,
            parity: 2,
        }])],
        period(),
    );
    assert_eq!(
        expand(impossible, NaiveDate::from_ymd_opt(2026, 8, 31).unwrap()).unwrap_err(),
        "course_weeks"
    );
}

#[test]
fn custom_time_overrides_period_template_and_places_teacher_without_leaking_secrets() {
    let mut item = course(vec![Weeks {
        start_week: 1,
        end_week: 1,
        parity: 0,
    }]);
    item.start_time = "22:00".into();
    item.end_time = "23:30".into();
    let result = expand(
        draft(vec![item], period()),
        NaiveDate::from_ymd_opt(2026, 8, 31).unwrap(),
    )
    .unwrap();
    let item = result.values().min_by_key(|row| row.start).unwrap();
    assert_eq!((item.start.hour(), item.start.minute()), (14, 0));
    assert_eq!((item.end.hour(), item.end.minute()), (15, 30));
}

#[test]
fn reviewed_draft_is_frozen_single_use_and_reimported_without_duplication() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let pending = Pending::default();
    let rows = || {
        draft(
            (0..2)
                .map(|_| {
                    course(vec![Weeks {
                        start_week: 1,
                        end_week: 4,
                        parity: 1,
                    }])
                })
                .collect(),
            period(),
        )
    };
    let first = prepare(&store, &pending, rows()).unwrap();
    assert_eq!((first.existing, first.count, first.removed), (0, 2, 0));
    let other = prepare(&store, &pending, rows()).unwrap();
    assert_eq!(
        confirm(&mut store, &pending, &first.token).unwrap_err(),
        "stale_revision"
    );
    confirm(&mut store, &pending, &other.token).unwrap();
    assert_eq!(
        confirm(&mut store, &pending, &other.token).unwrap_err(),
        "stale_revision"
    );
    let again = prepare(&store, &pending, rows()).unwrap();
    assert_eq!((again.existing, again.count, again.removed), (2, 2, 0));
    confirm(&mut store, &pending, &again.token).unwrap();
    let mut changed = rows();
    changed.rows.truncate(1);
    changed.rows[0].weeks[0].end_week = 1;
    let removal = prepare(&store, &pending, changed).unwrap();
    assert_eq!(
        (removal.existing, removal.count, removal.removed),
        (2, 1, 1)
    );
}

#[test]
fn restart_retains_confirmed_weeks_and_discards_an_unconfirmed_replacement() {
    let dir = tempfile::tempdir().unwrap();
    let rows = |end_week| {
        draft(
            vec![course(vec![Weeks {
                start_week: 1,
                end_week,
                parity: 1,
            }])],
            period(),
        )
    };
    {
        let mut store = Store::open(dir.path()).unwrap();
        let pending = Pending::default();
        let first = prepare(&store, &pending, rows(4)).unwrap();
        assert!(store.courses().unwrap().is_empty());
        confirm(&mut store, &pending, &first.token).unwrap();
        let preview = prepare(&store, &pending, rows(1)).unwrap();
        assert_eq!(preview.removed, 1);
    }
    let mut store = Store::open(dir.path()).unwrap();
    let pending = Pending::default();
    assert_eq!(store.courses().unwrap().len(), 2);
    let repeated = prepare(&store, &pending, rows(4)).unwrap();
    assert_eq!(
        (repeated.count, repeated.existing, repeated.removed),
        (2, 2, 0)
    );
    confirm(&mut store, &pending, &repeated.token).unwrap();
    assert_eq!(store.courses().unwrap().len(), 2);
}

#[test]
fn reimport_distinguishes_room_move_and_cancellation() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let pending = Pending::default();
    let make = || {
        draft(
            vec![course(vec![Weeks {
                start_week: 1,
                end_week: 2,
                parity: 0,
            }])],
            period(),
        )
    };
    let initial = prepare(&store, &pending, make()).unwrap();
    assert_eq!(initial.changes.len(), 2);
    confirm(&mut store, &pending, &initial.token).unwrap();
    assert!(prepare(&store, &pending, make())
        .unwrap()
        .changes
        .is_empty());
    let mut new = make();
    new.rows[0].day = 2;
    new.rows[0].room = "西楼".into();
    new.rows[0].weeks[0].end_week = 1;
    let preview = prepare(&store, &pending, new).unwrap();
    for label in ["调时", "换教室", "取消"] {
        assert!(preview.changes.iter().any(|s| s.starts_with(label)));
    }
}
