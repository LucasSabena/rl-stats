//! Importing old matches from end to end: a site that answers like
//! ballchasing.com, a replay saved by the game, and a real database.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use rl_stats_lib::core::history_import::ballchasing::Client;
use rl_stats_lib::core::history_import::epic_report::EpicTotals;
use rl_stats_lib::core::history_import::job::{ImportError, ImportJob, ImportProgress, Origin};
use rl_stats_lib::core::models::PlayerStats;
use rl_stats_lib::core::settings::{get_settings, set_settings};
use rl_stats_lib::core::storage::{
    self, init_storage, DbPool, FinishMatchUpdate, MatchPlayerRow, RatingPoint, SeasonHistory,
    SeasonRow,
};
use serde_json::{json, Value};

const ME: &str = "Steam|111|0";
const KEY: &str = "my-key";
const REPLAY: &[u8] = include_bytes!("fixtures/ranked_doubles.replay");

fn database(me: &str) -> DbPool {
    let pool = init_storage(temp_folder().join("test.db")).unwrap();
    let mut settings = get_settings(&pool).unwrap();
    settings.local_primary_id = Some(me.into());
    set_settings(&pool, &settings).unwrap();
    pool
}

fn temp_folder() -> PathBuf {
    let folder = std::env::temp_dir().join(format!("rl_import_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&folder).unwrap();
    folder
}

fn at(time: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(time).unwrap().to_utc()
}

/// Two players a page, and what a test wants it to answer for some replays.
#[derive(Default)]
struct Site {
    replays: Vec<Value>,
    answers: HashMap<String, Vec<(StatusCode, Value)>>,
    asked: Vec<String>,
}

type Shared = Arc<Mutex<Site>>;

impl Site {
    async fn open(replays: Vec<Value>) -> (Shared, String) {
        let site = Arc::new(Mutex::new(Site {
            replays,
            ..Default::default()
        }));
        let router = Router::new()
            .route("/api/", get(owner))
            .route("/api/replays", get(list))
            .route("/api/replays/{id}", get(detail))
            .with_state(site.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}/api", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        (site, api)
    }
}

fn denied(headers: &HeaderMap) -> Option<Response> {
    let key = headers
        .get("authorization")
        .and_then(|key| key.to_str().ok());
    (key != Some(KEY))
        .then(|| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "invalid API key" })),
            )
        })
        .map(IntoResponse::into_response)
}

async fn owner(headers: HeaderMap) -> Response {
    let owner = json!({ "steam_id": "111", "name": "Yo", "type": "regular" });
    denied(&headers).unwrap_or_else(|| Json(owner).into_response())
}

async fn list(
    State(site): State<Shared>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Some(denied) = denied(&headers) {
        return denied;
    }
    let host = headers["host"].to_str().unwrap();
    let account = &query["player-id"];
    let after: usize = query.get("after").map_or(0, |after| after.parse().unwrap());
    let site = site.lock().unwrap();
    let found: Vec<Value> = site
        .replays
        .iter()
        .filter(|replay| {
            ["blue", "orange"].iter().any(|team| {
                let players = replay[team]["players"].as_array().unwrap();
                players.iter().any(|player| {
                    let id = &player["id"];
                    format!("{}:{}", id["platform"], id["id"]).replace('"', "") == *account
                })
            })
        })
        .map(|replay| json!({ "id": replay["id"], "link": "" }))
        .collect();
    let mut page = json!({ "list": found.iter().skip(after).take(2).collect::<Vec<_>>() });
    if found.len() > after + 2 {
        page["next"] = json!(format!(
            "http://{host}/api/replays?player-id={account}&after={}",
            after + 2
        ));
    }
    Json(page).into_response()
}

async fn detail(
    State(site): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Some(denied) = denied(&headers) {
        return denied;
    }
    let mut site = site.lock().unwrap();
    site.asked.push(id.clone());
    if let Some(answers) = site
        .answers
        .get_mut(&id)
        .filter(|answers| !answers.is_empty())
    {
        let (status, body) = answers.remove(0);
        return (status, [("retry-after", "0")], Json(body)).into_response();
    }
    let replay = site.replays.iter().find(|replay| replay["id"] == *id);
    Json(replay.unwrap().clone()).into_response()
}

fn player(id: &str, name: &str, goals: i32) -> Value {
    json!({
        "name": name,
        "id": { "platform": "steam", "id": id },
        "car_id": 4284,
        "stats": {
            "core": {
                "score": 300, "goals": goals, "assists": 1, "saves": 2, "shots": 4, "mvp": false,
            },
            "boost": {
                "bpm": 403, "avg_amount": 51.36, "amount_collected": 2713,
                "time_zero_boost": 44.93, "time_full_boost": 43.44,
            },
            "movement": {
                "avg_speed": 1540, "total_distance": 578827, "time_supersonic_speed": 60.0,
                "time_boost_speed": 150.0, "time_slow_speed": 180.0, "time_ground": 230.0,
                "time_low_air": 150.0, "time_high_air": 10.0,
            },
            "demo": { "inflicted": 3, "taken": 0 },
        },
    })
}

/// A ranked 2v2 won 3-1, that ended at `date`.
fn replay(id: &str, date: &str) -> Value {
    json!({
        "id": id,
        "status": "ok",
        "rocket_league_id": format!("{id}0000"),
        "match_guid": format!("{id}FFFF"),
        "map_code": "Stadium_P",
        "match_type": "Online",
        "team_size": 2,
        "playlist_id": "ranked-doubles",
        "duration": 390,
        "overtime": false,
        "date": date,
        "date_has_timezone": true,
        "blue": {
            "players": [player("111", "Yo", 2), player("222", "Amigo", 1)],
            "stats": { "core": { "goals": 3 } },
        },
        "orange": {
            "players": [player("333", "Rival", 1), player("444", "Otro", 0)],
            "stats": { "core": { "goals": 1 } },
        },
    })
}

async fn import(pool: &DbPool, api: &str, key: &str) -> ImportProgress {
    let mut client = Client::new(api, key).unwrap();
    client.pause = Duration::ZERO;
    let new_key = Some(key.to_string());
    run(pool, Origin::Ballchasing { client, new_key }).await
}

async fn import_folder(pool: &DbPool, folder: PathBuf) -> ImportProgress {
    run(pool, Origin::Folders(vec![folder])).await
}

async fn run(pool: &DbPool, origin: Origin) -> ImportProgress {
    let job = ImportJob::default();
    job.run(pool, origin, |_| {}).await;
    let progress = job.progress();
    assert!(!progress.running);
    progress
}

/// Every match, oldest first: guid, type, playlist, status and score.
fn matches(pool: &DbPool) -> Vec<(i64, String)> {
    let conn = pool.get().unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT id, guid || ' ' || match_type || ' ' || COALESCE(playlist, '-') || ' '
                    || status || ' ' || score_blue || '-' || score_orange
             FROM matches ORDER BY start_time",
        )
        .unwrap();
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)));
    rows.unwrap().map(Result::unwrap).collect()
}

fn stats(pool: &DbPool, match_id: i64, primary_id: &str) -> PlayerStats {
    let (_, players) = storage::get_match_detail(pool, match_id).unwrap();
    let player = players.into_iter().find(|p| p.primary_id == primary_id);
    player.unwrap().stats
}

fn played_and_won(pool: &DbPool) -> (i32, i32) {
    let days = storage::get_daily_rollups(pool, "2000-01-01", "2100-01-01").unwrap();
    days.iter().fold((0, 0), |(played, won), day| {
        (played + day.matches_played, won + day.wins)
    })
}

/// What the app saves when it is there for the match.
fn record(pool: &DbPool, guid: &str, start: &str, end: &str, people: &[(&str, i32)]) -> i64 {
    let id = storage::insert_match(pool, guid, at(start), None, true, Some("ranked"), None);
    let id = id.unwrap();
    let update = FinishMatchUpdate {
        end_time: at(end),
        score_blue: 3,
        score_orange: 1,
        winner: Some(0),
        is_overtime: false,
        duration_seconds: 420,
        status: "completed",
    };
    storage::finish_match(pool, id, update).unwrap();
    for (primary_id, team_num) in people {
        let row = MatchPlayerRow {
            player_id: storage::get_or_create_player(pool, primary_id, primary_id).unwrap(),
            team_num: *team_num,
            stats: PlayerStats {
                score: 555,
                touches: 40,
                ..Default::default()
            },
            head_to_head_json: None,
        };
        storage::insert_match_player(pool, id, row).unwrap();
    }
    id
}

#[tokio::test]
async fn brings_every_match_once() {
    let pool = database(ME);
    let (site, api) = Site::open(vec![
        replay("CC", "2023-05-03T20:00:00-03:00"),
        replay("BB", "2021-05-02T20:00:00-03:00"),
        replay("AA", "2019-05-01T20:00:00-03:00"),
    ])
    .await;

    let progress = import(&pool, &api, KEY).await;
    assert_eq!(progress.error, None);
    assert_eq!((progress.total, progress.done), (3, 3));
    assert_eq!((progress.added, progress.linked), (3, 0));
    let saved = matches(&pool);
    assert_eq!(saved[0].1, "AAFFFF ranked Doubles completed 3-1");
    assert_eq!(played_and_won(&pool), (3, 3));

    let (stored, players) = storage::get_match_detail(&pool, saved[0].0).unwrap();
    assert_eq!(stored.end_time, Some(at("2019-05-01T23:00:00Z")));
    assert_eq!(stored.start_time, at("2019-05-01T22:53:30Z"));
    assert_eq!(stored.arena.as_deref(), Some("stadium_p"));
    assert_eq!(players.len(), 4);
    let mine = stats(&pool, saved[0].0, ME);
    assert_eq!((mine.goals, mine.assists, mine.saves), (2, 1, 2));
    assert_eq!((mine.shots, mine.score, mine.demos), (4, 300, 3));
    assert_eq!((mine.boost, mine.car.as_deref()), (51, Some("body_grain")));
    let telemetry = mine.telemetry.unwrap();
    assert_eq!(telemetry.seconds, 390.0);
    assert!((telemetry.avg_speed - 55.44).abs() < 0.01);
    assert!((telemetry.distance - 5788.27).abs() < 0.01);
    assert_eq!((telemetry.air_seconds, telemetry.boost_used), (160.0, 2620));

    // The second time there is nothing left to ask for.
    site.lock().unwrap().asked.clear();
    let progress = import(&pool, &api, KEY).await;
    assert_eq!((progress.total, progress.added), (0, 0));
    assert!(site.lock().unwrap().asked.is_empty());

    let totals = storage::imported_totals(&pool).unwrap();
    assert_eq!((totals.added, totals.linked), (3, 0));
    assert_eq!(totals.oldest.as_deref(), Some("2019-05-01T22:53:30+00:00"));
    let origin = storage::match_origin(&pool, saved[0].0).unwrap().unwrap();
    assert_eq!(
        (origin.source.as_str(), origin.source_id.as_str()),
        ("ballchasing", "AA")
    );
}

#[tokio::test]
async fn completes_what_the_app_recorded_without_changing_it() {
    let pool = database(ME);
    let people = [
        (ME, 0),
        ("Steam|222|0", 0),
        ("Steam|333|0", 1),
        ("Steam|444|0", 1),
    ];
    let (start, end) = ("2026-05-01T10:00:00Z", "2026-05-01T10:07:00Z");
    // The same id written another way, and one match without any id in common.
    let by_id = record(&pool, "aaffff", start, end, &people);
    let by_people = record(
        &pool,
        "local-1",
        "2026-05-02T10:00:00Z",
        "2026-05-02T10:07:00Z",
        &people,
    );
    let (_, api) = Site::open(vec![
        replay("BB", "2026-05-02T10:06:10Z"),
        replay("AA", "2026-05-01T10:06:10Z"),
    ])
    .await;

    let progress = import(&pool, &api, KEY).await;
    assert_eq!((progress.added, progress.linked), (0, 2));
    assert_eq!(matches(&pool).len(), 2);
    for match_id in [by_id, by_people] {
        let mine = stats(&pool, match_id, ME);
        assert_eq!((mine.score, mine.touches, mine.goals), (555, 40, 0));
        assert_eq!((mine.boost, mine.car.as_deref()), (51, Some("body_grain")));
        assert_eq!(mine.telemetry.unwrap().seconds, 390.0);
        assert!(storage::match_origin(&pool, match_id).unwrap().is_none());
    }
    assert!(matches(&pool)[0].1.contains("ranked Doubles"));
}

#[tokio::test]
async fn friends_who_play_in_a_row_keep_both_matches() {
    let pool = database(ME);
    // Same score, same pair, two minutes apart, but against somebody else.
    let people = [
        (ME, 0),
        ("Steam|222|0", 0),
        ("Steam|777|0", 1),
        ("Steam|888|0", 1),
    ];
    let (start, end) = ("2026-05-01T10:02:00Z", "2026-05-01T10:04:10Z");
    record(&pool, "OTHER", start, end, &people);
    let (_, api) = Site::open(vec![replay("AA", "2026-05-01T10:06:10Z")]).await;

    let progress = import(&pool, &api, KEY).await;
    assert_eq!((progress.added, progress.linked), (1, 0));
    assert_eq!(matches(&pool).len(), 2);
}

#[tokio::test]
async fn two_uploads_of_the_same_match_count_once() {
    let pool = database(ME);
    let mut other = replay("BB", "2019-05-01T20:00:40-03:00");
    other["match_guid"] = json!("AAFFFF");
    // An old one, whose date does not say which time zone it is in.
    let mut old = replay("CC", "2019-05-02T04:00:00Z");
    old["match_guid"] = Value::Null;
    old["date_has_timezone"] = json!(false);
    let (_, api) = Site::open(vec![replay("AA", "2019-05-01T20:00:00-03:00"), other, old]).await;

    let progress = import(&pool, &api, KEY).await;
    assert_eq!((progress.added, progress.linked), (1, 2));
    assert_eq!(matches(&pool).len(), 1);
    assert_eq!(played_and_won(&pool), (1, 1));
}

#[tokio::test]
async fn goes_around_what_the_site_cannot_give() {
    let pool = database(ME);
    let failed = json!({ "id": "BB", "status": "failed" });
    let mut offline = replay("DD", "2020-05-04T20:00:00Z");
    offline["playlist_id"] = json!("offline");
    let (site, api) = Site::open(vec![
        replay("FF", "2020-05-06T20:00:00Z"),
        replay("EE", "2020-05-05T20:00:00Z"),
        offline,
        replay("CC", "2020-05-03T20:00:00Z"),
        replay("BB", "2020-05-02T20:00:00Z"),
        replay("AA", "2020-05-01T20:00:00Z"),
    ])
    .await;
    let broken = (
        StatusCode::INTERNAL_SERVER_ERROR,
        json!({ "error": "oops" }),
    );
    let pending = json!({ "id": "CC", "status": "pending" });
    let gone = (StatusCode::NOT_FOUND, json!({ "error": "not found" }));
    let slow_down = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "error": "Too many requests" }),
    );
    site.lock().unwrap().answers = HashMap::from([
        ("FF".into(), vec![broken; 3]),
        ("EE".into(), vec![gone]),
        ("CC".into(), vec![(StatusCode::OK, pending)]),
        ("BB".into(), vec![(StatusCode::OK, failed)]),
        ("AA".into(), vec![slow_down]),
    ]);

    let mut client = Client::new(&api, KEY).unwrap();
    client.pause = Duration::ZERO;
    let waits = Mutex::new(0);
    let job = ImportJob::default();
    let origin = Origin::Ballchasing {
        client,
        new_key: None,
    };
    job.run(&pool, origin, |progress| {
        *waits.lock().unwrap() += i32::from(progress.waiting_until.is_some());
    })
    .await;
    let progress = job.progress();
    assert_eq!(progress.error, None);
    assert_eq!(
        (progress.done, progress.added, progress.unusable),
        (6, 1, 2)
    );
    assert_eq!((*waits.lock().unwrap(), progress.waiting_until), (1, None));

    // The ones that may work later are asked for again, and only those.
    site.lock().unwrap().asked.clear();
    let progress = import(&pool, &api, KEY).await;
    assert_eq!(progress.added, 3);
    assert_eq!(site.lock().unwrap().asked, ["FF", "EE", "CC"]);
}

#[tokio::test]
async fn gives_up_when_the_site_is_down() {
    let pool = database(ME);
    let days = ["01", "02", "03", "04"];
    let replays = days.map(|day| replay(day, &format!("2020-05-{day}T20:00:00Z")));
    let (site, api) = Site::open(replays.to_vec()).await;
    let broken = (StatusCode::BAD_GATEWAY, json!({}));
    site.lock().unwrap().answers = days
        .map(|day| (day.to_string(), vec![broken.clone(); 3]))
        .into();

    let progress = import(&pool, &api, KEY).await;
    assert_eq!(progress.error, Some(ImportError::Unreachable));
    assert_eq!(site.lock().unwrap().asked.len(), 9);
}

#[tokio::test]
async fn only_remembers_a_key_that_works() {
    let pool = database("Epic|abc|0");
    let (_, api) = Site::open(vec![]).await;
    let progress = import(&pool, &api, "wrong").await;
    assert_eq!(progress.error, Some(ImportError::InvalidKey));
    assert_eq!(storage::ballchasing_key(&pool).unwrap(), None);

    let progress = import(&pool, &api, KEY).await;
    assert_eq!(progress.error, None);
    assert_eq!(
        storage::ballchasing_key(&pool).unwrap().as_deref(),
        Some(KEY)
    );
    // The key is of a Steam account the app does not know about.
    assert_eq!(progress.other_accounts[0].primary_id, ME);

    // It is a secret: it does not travel with the settings.
    let settings = serde_json::to_string(&get_settings(&pool).unwrap()).unwrap();
    assert!(!settings.contains(KEY));
    storage::set_ballchasing_key(&pool, None).unwrap();
    assert_eq!(storage::ballchasing_key(&pool).unwrap(), None);
}

#[tokio::test]
async fn stopping_keeps_what_was_saved() {
    let pool = database(ME);
    let (_, api) = Site::open(vec![
        replay("BB", "2020-05-02T20:00:00Z"),
        replay("AA", "2020-05-01T20:00:00Z"),
    ])
    .await;
    let mut client = Client::new(&api, KEY).unwrap();
    client.pause = Duration::ZERO;
    let job = ImportJob::default();
    let origin = Origin::Ballchasing {
        client,
        new_key: None,
    };
    let watch = async {
        while job.progress().added == 0 {
            tokio::task::yield_now().await;
        }
        job.stop();
    };
    tokio::join!(job.run(&pool, origin, |_| {}), watch);
    assert!(!job.progress().running);
    assert_eq!((job.progress().added, matches(&pool).len()), (1, 1));

    let progress = import(&pool, &api, KEY).await;
    assert_eq!((progress.added, matches(&pool).len()), (1, 2));
}

#[tokio::test]
async fn undoing_leaves_the_recorded_matches() {
    let pool = database(ME);
    let people = [
        (ME, 0),
        ("Steam|222|0", 0),
        ("Steam|333|0", 1),
        ("Steam|444|0", 1),
    ];
    let (start, end) = ("2026-05-01T10:00:00Z", "2026-05-01T10:07:00Z");
    let recorded = record(&pool, "AAFFFF", start, end, &people);
    let mut old = replay("BB", "2020-05-02T20:00:00Z");
    old["orange"]["players"][0]["id"]["id"] = json!("999");
    let (_, api) = Site::open(vec![replay("AA", "2026-05-01T10:06:10Z"), old]).await;
    assert_eq!(import(&pool, &api, KEY).await.added, 1);
    let has_999 = |pool: &DbPool| {
        let id = storage::find_player_id_by_primary_id(pool, "Steam|999|0");
        id.unwrap().is_some()
    };
    assert!(has_999(&pool));

    assert_eq!(storage::remove_imported_matches(&pool).unwrap(), 1);
    assert_eq!(matches(&pool), [(recorded, matches(&pool)[0].1.clone())]);
    assert_eq!(played_and_won(&pool), (1, 1));
    assert!(!has_999(&pool));
    // And it can be done all over again.
    assert_eq!(import(&pool, &api, KEY).await.added, 1);
}

#[tokio::test]
async fn reads_the_replays_of_a_folder() {
    let me = "PS4|1000000000000000004|0";
    let pool = database(me);
    let folder = temp_folder();
    let inner = folder.join("2026");
    std::fs::create_dir(&inner).unwrap();
    std::fs::write(folder.join("renamed.replay"), REPLAY).unwrap();
    std::fs::write(
        inner.join("0F1E2D3C4B5A69788796A5B4C3D2E1F0.REPLAY"),
        REPLAY,
    )
    .unwrap();
    std::fs::write(inner.join("broken.replay"), &REPLAY[..5000]).unwrap();
    std::fs::write(inner.join("notes.txt"), "nothing").unwrap();

    let progress = import_folder(&pool, folder.clone()).await;
    assert_eq!((progress.total, progress.done), (3, 3));
    assert_eq!((progress.added, progress.unusable), (1, 1));
    let saved = matches(&pool);
    // One all, and orange won because blue left.
    assert_eq!(
        saved[0].1,
        "A1B2C3D4E5F60718293A4B5C6D7E8F90 ranked Doubles completed 1-1"
    );
    assert_eq!(played_and_won(&pool), (1, 0));
    let goals: Vec<Value> = storage::get_match_events(&pool, saved[0].0)
        .unwrap()
        .iter()
        .map(|event| serde_json::from_str(&event.event_data).unwrap())
        .collect();
    assert_eq!(goals.len(), 2);
    assert_eq!(goals[0]["scorer"]["id"], me);
    assert_eq!(goals[0]["gameTimeRemaining"], 282);
    let rival = stats(&pool, saved[0].0, "Epic|e2000000000000000000000000000002|0");
    assert_eq!((rival.goals, rival.kickoff_goals), (1, 1));

    // The file with the name the game gives it is not even opened.
    let progress = import_folder(&pool, folder).await;
    assert_eq!((progress.total, progress.added), (2, 0));

    // The same replay, uploaded: the boost read from the file stays.
    let mut uploaded = replay("AA", "2026-06-10T21:14:45Z");
    uploaded["rocket_league_id"] = json!("0f1e2d3c4b5a69788796a5b4c3d2e1f0");
    uploaded["match_guid"] = Value::Null;
    uploaded["orange"]["players"][0]["id"] =
        json!({ "platform": "epic", "id": "e2000000000000000000000000000002" });
    let mut settings = get_settings(&pool).unwrap();
    settings.link_player_id(ME);
    set_settings(&pool, &settings).unwrap();
    let (_, api) = Site::open(vec![uploaded]).await;
    let progress = import(&pool, &api, KEY).await;
    assert_eq!((progress.added, progress.linked), (0, 1));
    let rival = stats(&pool, saved[0].0, "Epic|e2000000000000000000000000000002|0");
    assert_eq!((rival.goals, rival.boost), (1, 28));
}

#[tokio::test]
async fn asks_about_accounts_that_may_be_mine() {
    let pool = database("Epic|abc|0");
    let mut old = replay("AA", "2016-05-01T20:00:00Z");
    old["recorder"] = json!("Yo de antes");
    old["blue"]["players"][0]["name"] = json!("Yo de antes");
    old["blue"]["players"][1]["id"] = json!({ "platform": "epic", "id": "ABC" });
    let (site, api) = Site::open(vec![old.clone()]).await;
    // Searching for my account finds it, but by then I am not in it any more.
    old["blue"]["players"][1]["id"]["id"] = json!("another");
    site.lock().unwrap().answers = HashMap::from([("AA".into(), vec![(StatusCode::OK, old)])]);
    let mut settings = get_settings(&pool).unwrap();
    settings.local_primary_id = Some("Epic|ABC|0".into());
    set_settings(&pool, &settings).unwrap();

    let progress = import(&pool, &api, KEY).await;
    assert_eq!((progress.added, progress.not_mine), (0, 1));
    let suggested = &progress.other_accounts[0];
    assert_eq!(suggested.primary_id, ME);
    assert_eq!((suggested.name.as_str(), suggested.matches), ("Yo", 1));
}

#[test]
fn seasons_add_up_over_time() {
    let pool = database(ME);
    let rating = |at: &str, mmr| RatingPoint {
        playlist: "doubles".into(),
        at: at.into(),
        mmr,
    };
    let mut history = SeasonHistory {
        account: ME.into(),
        seasons: vec![SeasonRow {
            season: 12,
            data: json!({ "wins": 10 }),
        }],
        ratings: vec![rating("2023-01-01T00:00:00Z", 900)],
    };
    storage::save_season_history(&pool, &history).unwrap();
    // Saved again later on: the season went on, and the old ratings are gone.
    history.seasons = vec![
        SeasonRow {
            season: 13,
            data: json!({ "wins": 30 }),
        },
        SeasonRow {
            season: 12,
            data: json!({ "wins": 20 }),
        },
    ];
    history.ratings = vec![rating("2023-06-01T00:00:00Z", 950)];
    storage::save_season_history(&pool, &history).unwrap();

    let saved = storage::get_season_histories(&pool).unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].seasons, history.seasons);
    let ratings: Vec<i32> = saved[0].ratings.iter().map(|point| point.mmr).collect();
    assert_eq!(ratings, [900, 950]);

    storage::delete_season_history(&pool, ME).unwrap();
    assert!(storage::get_season_histories(&pool).unwrap().is_empty());
}

#[test]
fn epic_totals_are_kept_until_forgotten() {
    let pool = database(ME);
    assert_eq!(storage::epic_totals(&pool).unwrap(), None);

    let mut totals = EpicTotals {
        matches: 5120,
        ..Default::default()
    };
    storage::set_epic_totals(&pool, Some(&totals)).unwrap();
    // A newer report takes the place of the old one.
    totals.matches = 5300;
    storage::set_epic_totals(&pool, Some(&totals)).unwrap();
    // They are not one of the settings: saving those leaves them alone.
    let settings = get_settings(&pool).unwrap();
    set_settings(&pool, &settings).unwrap();
    assert_eq!(storage::epic_totals(&pool).unwrap(), Some(totals.clone()));

    storage::set_epic_totals(&pool, None).unwrap();
    assert_eq!(storage::epic_totals(&pool).unwrap(), None);

    storage::set_epic_totals(&pool, Some(&totals)).unwrap();
    storage::clear_all_data(&pool).unwrap();
    assert_eq!(storage::epic_totals(&pool).unwrap(), None);
}
