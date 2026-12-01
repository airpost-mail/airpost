// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Airpost contributors

//! The socket read methods on the debug binary,
//! against a database seeded before launch and an account whose servers refuse connections.

#![cfg(unix)]

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use airpost_ipc::{
    code, feature, method, Client, CountsGetResult, MessagesGetResult, MetadataListResult,
    QueryResult, SubscriptionsListResult, TasksListResult, ThreadsGetResult, ThreadsListResult,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

const ACCOUNT_ID: &str = "c0ffee-harness";
const OTHER: &str = "other-acc";
const ACCOUNT: &str = r#"{"id":"c0ffee-harness","emailAddress":"me@example.com","provider":"imap","settings":{"imap_host":"127.0.0.1","imap_port":1,"imap_username":"me","imap_password":"x","imap_security":"none","smtp_host":"127.0.0.1","smtp_port":1,"smtp_username":"me","smtp_password":"x","smtp_security":"none","imap_allow_insecure_ssl":false,"smtp_allow_insecure_ssl":false}}"#;
const THREADS: usize = 120;
const BASE_TS: i64 = 1_600_000_000;

fn airpost_engine(config: &Path) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_airpost-engine"));
    c.env("CONFIG_DIR_PATH", config)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    c
}

fn db(config: &Path) -> Connection {
    let c = Connection::open(config.join("airpost.db")).unwrap();
    c.busy_timeout(Duration::from_secs(60)).unwrap();
    c
}

fn thread_id(i: usize) -> String {
    format!("t:{i:03}")
}

/// Three threads share each timestamp, so paging has to break ties on the id.
fn thread_ts(i: usize) -> i64 {
    BASE_TS + (i / 3) as i64
}

fn insert_thread(c: &Connection, account: &str, id: &str, ts: i64, categories: &[&str]) {
    insert_thread_in(c, account, id, ts, categories, true);
}

/// A thread whose `ThreadCategory` rows carry `in_all_mail`.
fn insert_thread_in(
    c: &Connection,
    account: &str,
    id: &str,
    ts: i64,
    categories: &[&str],
    in_all_mail: bool,
) {
    let data = json!({"id": id, "aid": account, "__cls": "Thread", "v": 1, "lmt": ts,
        "subject": format!("Subject {id}")});
    c.execute(
        "INSERT INTO Thread (id, accountId, version, data, subject, lastMessageTimestamp, \
         lastMessageReceivedTimestamp) VALUES (?, ?, 1, ?, ?, ?, ?)",
        params![
            id,
            account,
            data.to_string(),
            data["subject"].as_str(),
            ts,
            ts
        ],
    )
    .unwrap();
    for cat in categories {
        c.execute(
            "INSERT INTO ThreadCategory (id, value, inAllMail, unread, \
             lastMessageReceivedTimestamp, lastMessageSentTimestamp) VALUES (?, ?, ?, 0, ?, ?)",
            params![id, cat, in_all_mail, ts, ts],
        )
        .unwrap();
    }
}

fn insert_category(c: &Connection, table: &str, id: &str, path: &str, role: &str) {
    let data = json!({"id": id, "aid": ACCOUNT_ID, "__cls": table, "v": 1, "path": path,
        "role": role});
    c.execute(
        &format!(
            "INSERT INTO {table} (id, accountId, version, data, path, role) \
             VALUES (?, ?, 1, ?, ?, ?)"
        ),
        params![id, ACCOUNT_ID, data.to_string(), path, role],
    )
    .unwrap();
}

fn insert_message(c: &Connection, id: &str, thread: &str, date: i64, files: Value) {
    let data = json!({"id": id, "aid": ACCOUNT_ID, "__cls": "Message", "v": 1,
        "threadId": thread, "date": date, "files": files});
    c.execute(
        "INSERT INTO Message (id, accountId, version, data, date, threadId) \
         VALUES (?, ?, 1, ?, ?, ?)",
        params![id, ACCOUNT_ID, data.to_string(), date, thread],
    )
    .unwrap();
}

fn insert_contact(
    c: &Connection,
    account: &str,
    id: &str,
    email: &str,
    name: &str,
    refs: i64,
    hidden: bool,
) {
    let data = json!({"id": id, "aid": account, "__cls": "Contact", "v": 1, "email": email,
        "name": name, "refs": refs});
    c.execute(
        "INSERT INTO Contact (id, data, accountId, email, version, refs, hidden) \
         VALUES (?, ?, ?, ?, 1, ?, ?)",
        params![
            id,
            data.to_string().into_bytes(),
            account,
            email,
            refs,
            hidden
        ],
    )
    .unwrap();
    let content = format!("{} {name}", email.replacen('@', " ", 1));
    c.execute(
        "INSERT INTO ContactSearch (content_id, content) VALUES (?, ?)",
        params![id, content],
    )
    .unwrap();
}

/// Even threads are in the inbox folder, odd ones in Archive; every fifth also has the
/// Work label. `t:000` has two messages, the first with a body and a file.
fn seed(config: &Path) {
    let c = db(config);
    insert_category(&c, "Folder", "f-inbox", "INBOX", "inbox");
    insert_category(&c, "Folder", "f-arch", "Archive", "archive");
    insert_category(&c, "Label", "l-work", "Work", "");
    insert_category(&c, "Label", "l-imp", "[Gmail]/Important", "important");
    c.execute(
        "INSERT INTO ThreadCounts (categoryId, unread, total) VALUES ('f-inbox', 2, 60)",
        [],
    )
    .unwrap();
    for i in 0..THREADS {
        let folder = if i % 2 == 0 { "f-inbox" } else { "f-arch" };
        let mut cats = vec![folder];
        if i % 5 == 0 {
            cats.push("l-work");
        }
        insert_thread(&c, ACCOUNT_ID, &thread_id(i), thread_ts(i), &cats);
    }
    insert_thread(&c, OTHER, "t:other", BASE_TS + 10_000, &["f-inbox"]);

    insert_message(
        &c,
        "m-1",
        "t:000",
        BASE_TS,
        json!([{"id": "file-1", "filename": "a.pdf", "messageId": "m-1"}]),
    );
    insert_message(&c, "m-2", "t:000", BASE_TS + 5, json!([]));
    insert_message(&c, "m-3", "t:001", BASE_TS, json!([]));
    c.execute(
        "INSERT INTO MessageBody (id, value, fetchedAt) VALUES ('m-1', '<p>Hello body</p>', 0)",
        [],
    )
    .unwrap();
    // The placeholder a pending fetch leaves.
    c.execute(
        "INSERT INTO MessageBody (id, value) VALUES ('m-3', NULL)",
        [],
    )
    .unwrap();

    for (id, subject, body) in [
        ("t:001", "Quarterly report", "numbers inside"),
        (
            "t:002",
            r#"say "hello" NEAR(world)"#,
            "a -minus sign and col:on",
        ),
        ("t:other", "Quarterly report", "another account"),
    ] {
        c.execute(
            "INSERT INTO ThreadSearch (content_id, subject, to_, from_, categories, body) \
             VALUES (?, ?, '', '', '', ?)",
            params![id, subject, body],
        )
        .unwrap();
    }

    insert_contact(
        &c,
        ACCOUNT_ID,
        "c-1",
        "ann@example.com",
        "Ann Smith",
        5,
        false,
    );
    insert_contact(
        &c,
        ACCOUNT_ID,
        "c-2",
        "annie@example.org",
        "Annie",
        9,
        false,
    );
    insert_contact(
        &c,
        ACCOUNT_ID,
        "c-3",
        "ann.hidden@example.com",
        "Ann",
        50,
        true,
    );
    insert_contact(&c, OTHER, "c-4", "ann@other.com", "Ann Other", 99, false);

    for (id, account, status, class, extra) in [
        (
            "task-done",
            ACCOUNT_ID,
            "complete",
            "ChangeStarredTask",
            json!({}),
        ),
        (
            "task-other",
            OTHER,
            "complete",
            "ChangeStarredTask",
            json!({}),
        ),
        (
            "task-send",
            ACCOUNT_ID,
            "remote",
            "SendDraftTask",
            json!({"headerMessageId": "draft-1@x"}),
        ),
        (
            "task-save",
            ACCOUNT_ID,
            "remote",
            "SyncbackDraftTask",
            json!({"draft": {"hMsgId": "draft-1@x"}}),
        ),
    ] {
        let mut data = json!({"id": id, "aid": account, "__cls": class, "v": 1,
            "status": status, "error": null});
        for (k, v) in extra.as_object().unwrap() {
            data[k] = v.clone();
        }
        c.execute(
            "INSERT INTO Task (id, version, data, accountId, status) VALUES (?, 1, ?, ?, ?)",
            params![id, data.to_string(), account, status],
        )
        .unwrap();
    }

    for (id, plugin, expiration) in [
        ("m-1", "link-tracking", None),
        ("m-2", "link-tracking", None),
        ("m-2", "send-later", Some(1_900_000_000_i64)),
    ] {
        c.execute(
            "INSERT INTO ModelPluginMetadata (id, accountId, objectType, value, expiration) \
             VALUES (?, ?, 'Message', ?, ?)",
            params![id, ACCOUNT_ID, plugin, expiration],
        )
        .unwrap();
    }
}

struct Engine {
    dir: tempfile::TempDir,
    socket: PathBuf,
    child: Child,
}

impl Engine {
    fn start() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let status = airpost_engine(dir.path())
            .args(["--mode", "migrate"])
            .output()
            .unwrap()
            .status;
        assert!(status.success());
        seed(dir.path());
        let socket = dir.path().join("run").join("e.sock");
        let mut child = airpost_engine(dir.path())
            .args(["--mode", "sync", "--identity", "null", "--account", ACCOUNT])
            .arg("--socket")
            .arg(&socket)
            .spawn()
            .unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        stdout.read_line(&mut line).unwrap();
        if line.is_empty() {
            let mut stderr = String::new();
            let _ = child.stderr.take().unwrap().read_to_string(&mut stderr);
            panic!("exited with {:?}: {stderr}", child.wait().unwrap());
        }
        assert!(line.contains("listening"), "{line}");
        Engine { dir, socket, child }
    }

    fn hello(&self) -> Client {
        let mut c = Client::connect(&self.socket).unwrap();
        c.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        c.hello("read-api-test/1").unwrap();
        c
    }

    /// Kills the engine and checks that stderr stayed empty.
    fn stop(mut self) {
        assert!(self.child.try_wait().unwrap().is_none(), "exited early");
        self.child.kill().unwrap();
        self.child.wait().unwrap();
        let mut stderr = String::new();
        self.child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut stderr)
            .unwrap();
        assert_eq!(stderr, "");
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn ids(models: &[Value]) -> Vec<String> {
    models
        .iter()
        .map(|m| m["id"].as_str().unwrap().to_owned())
        .collect()
}

/// The ids of `threads`, newest first by `(lastMessageTimestamp, id)`.
fn expected_order(threads: impl Iterator<Item = usize>) -> Vec<String> {
    let mut v: Vec<(i64, String)> = threads.map(|i| (thread_ts(i), thread_id(i))).collect();
    v.sort_by(|a, b| b.cmp(a));
    v.into_iter().map(|(_, id)| id).collect()
}

fn list(c: &mut Client, params: Value) -> ThreadsListResult {
    c.call_as(method::THREADS_LIST, params).unwrap()
}

/// Every page of `params` until `next` is null.
fn list_all(c: &mut Client, mut params: Value) -> (Vec<String>, usize) {
    let mut all = Vec::new();
    let mut pages = 0;
    loop {
        let page = list(c, params.clone());
        pages += 1;
        all.extend(ids(&page.threads));
        match page.next {
            Some(next) => params["before"] = json!(next),
            None => return (all, pages),
        }
    }
}

fn error_code(c: &mut Client, m: &str, p: Value) -> Option<i64> {
    c.call(m, p).unwrap_err().code()
}

#[test]
fn folders_and_labels() {
    let e = Engine::start();
    let mut c = e.hello();
    let r: airpost_ipc::FoldersListResult = c
        .call_as(method::FOLDERS_LIST, json!({ "accountId": ACCOUNT_ID }))
        .unwrap();
    assert_eq!(ids(&r.folders), ["f-arch", "f-inbox"]);
    assert_eq!(r.folders[1]["role"], "inbox");
    assert_eq!(r.counts.len(), 1);
    assert_eq!(
        r.counts["f-inbox"],
        airpost_ipc::CategoryCounts {
            unread: 2,
            total: 60
        }
    );
    let r: airpost_ipc::LabelsListResult = c
        .call_as(method::LABELS_LIST, json!({ "accountId": ACCOUNT_ID }))
        .unwrap();
    assert_eq!(ids(&r.labels), ["l-work", "l-imp"]);
    assert!(r.counts.is_empty());
    assert_eq!(
        error_code(&mut c, method::FOLDERS_LIST, json!({ "accountId": OTHER })),
        Some(code::UNKNOWN_ACCOUNT)
    );
    assert_eq!(
        error_code(&mut c, method::LABELS_LIST, json!({})),
        Some(code::INVALID_PARAMS)
    );
    e.stop();
}

#[test]
fn threads_list_pages_and_filters() {
    let e = Engine::start();
    let mut c = e.hello();

    let first = list(&mut c, json!({ "accountId": ACCOUNT_ID }));
    assert_eq!(first.threads.len(), 50, "the default limit");
    assert_eq!(first.threads[0]["__cls"], "Thread");

    let (all, pages) = list_all(&mut c, json!({ "accountId": ACCOUNT_ID, "limit": 7 }));
    assert_eq!(pages, THREADS.div_ceil(7));
    assert_eq!(all, expected_order(0..THREADS), "no other account's thread");

    let (inbox, _) = list_all(
        &mut c,
        json!({ "accountId": ACCOUNT_ID, "role": "inbox", "limit": 9 }),
    );
    assert_eq!(inbox, expected_order((0..THREADS).step_by(2)));
    let (arch, _) = list_all(
        &mut c,
        json!({ "accountId": ACCOUNT_ID, "folderId": "f-arch", "limit": 500 }),
    );
    assert_eq!(arch, expected_order((1..THREADS).step_by(2)));
    let (work, pages) = list_all(
        &mut c,
        json!({ "accountId": ACCOUNT_ID, "labelId": "l-work", "limit": 10 }),
    );
    assert_eq!(work, expected_order((0..THREADS).step_by(5)));
    assert_eq!(pages, THREADS.div_ceil(5).div_ceil(10));
    let empty = list(
        &mut c,
        json!({ "accountId": ACCOUNT_ID, "labelId": "l-imp" }),
    );
    assert!(empty.threads.is_empty() && empty.next.is_none());

    // Threads added while paging: newer ones don't shift later pages, older ones show up.
    let page = list(&mut c, json!({ "accountId": ACCOUNT_ID, "limit": 30 }));
    let db = db(e.dir.path());
    insert_thread(&db, ACCOUNT_ID, "t:new", BASE_TS + 1_000, &["f-inbox"]);
    insert_thread(&db, ACCOUNT_ID, "t:old", BASE_TS - 1, &["f-inbox"]);
    let (rest, _) = list_all(
        &mut c,
        json!({ "accountId": ACCOUNT_ID, "limit": 30, "before": page.next.unwrap() }),
    );
    let mut seen = ids(&page.threads);
    seen.extend(rest);
    let mut expected = expected_order(0..THREADS);
    expected.push("t:old".into());
    assert_eq!(seen, expected);
    e.stop();
}

#[test]
fn threads_list_clamps_limit() {
    let e = Engine::start();
    let db = db(e.dir.path());
    let extra = airpost_ipc::READ_MAX_LIMIT + 10 - THREADS;
    for i in 0..extra {
        insert_thread(&db, ACCOUNT_ID, &format!("t:x{i:03}"), BASE_TS - 1, &[]);
    }
    let mut c = e.hello();
    let page = list(&mut c, json!({ "accountId": ACCOUNT_ID, "limit": 100_000 }));
    assert_eq!(page.threads.len(), airpost_ipc::READ_MAX_LIMIT);
    let rest = list(
        &mut c,
        json!({ "accountId": ACCOUNT_ID, "limit": 100_000, "before": page.next.unwrap() }),
    );
    assert_eq!(rest.threads.len(), 10);
    assert!(rest.next.is_none());
    let one = list(&mut c, json!({ "accountId": ACCOUNT_ID, "limit": 0 }));
    assert_eq!(ids(&one.threads), [thread_id(THREADS - 1)]);
    assert!(one.next.is_some());
    e.stop();
}

/// As in the desktop, a category lists only threads in all mail unless it is spam or
/// trash.
#[test]
fn threads_list_hides_threads_outside_all_mail() {
    let e = Engine::start();
    let db = db(e.dir.path());
    insert_category(&db, "Folder", "f-trash", "Trash", "trash");
    insert_category(&db, "Folder", "f-spam", "Spam", "spam");
    insert_thread_in(
        &db,
        ACCOUNT_ID,
        "t:trashed",
        BASE_TS + 1_000,
        &["f-trash", "l-work", "l-imp"],
        false,
    );
    insert_thread_in(
        &db,
        ACCOUNT_ID,
        "t:spam",
        BASE_TS + 1_000,
        &["f-spam", "f-inbox"],
        false,
    );
    let mut c = e.hello();
    let first = |c: &mut Client, p: Value| -> Vec<String> {
        let mut p = p;
        p["accountId"] = json!(ACCOUNT_ID);
        p["limit"] = json!(1);
        ids(&list(c, p).threads)
    };
    assert_eq!(first(&mut c, json!({ "labelId": "l-work" })), ["t:115"]);
    assert_eq!(
        first(&mut c, json!({ "role": "important" })),
        Vec::<String>::new()
    );
    assert_eq!(first(&mut c, json!({ "folderId": "f-inbox" })), ["t:118"]);
    assert_eq!(
        first(&mut c, json!({ "folderId": "f-trash" })),
        ["t:trashed"]
    );
    assert_eq!(first(&mut c, json!({ "role": "trash" })), ["t:trashed"]);
    assert_eq!(first(&mut c, json!({ "role": "spam" })), ["t:spam"]);
    e.stop();
}

#[test]
fn threads_list_errors() {
    let e = Engine::start();
    let mut c = e.hello();
    for (params, expected) in [
        (
            json!({ "accountId": ACCOUNT_ID, "folderId": "nope" }),
            code::NOT_FOUND,
        ),
        (
            json!({ "accountId": ACCOUNT_ID, "labelId": "nope" }),
            code::NOT_FOUND,
        ),
        // A label id is not a folder id.
        (
            json!({ "accountId": ACCOUNT_ID, "folderId": "l-work" }),
            code::NOT_FOUND,
        ),
        (
            json!({ "accountId": ACCOUNT_ID, "role": "spam" }),
            code::NOT_FOUND,
        ),
        (
            json!({ "accountId": ACCOUNT_ID, "folderId": "f-inbox", "labelId": "l-work" }),
            code::INVALID_PARAMS,
        ),
        // l-work's role is "", which must not resolve to it.
        (
            json!({ "accountId": ACCOUNT_ID, "role": "" }),
            code::INVALID_PARAMS,
        ),
        (
            json!({ "accountId": ACCOUNT_ID, "before": "garbage" }),
            code::INVALID_PARAMS,
        ),
        (
            json!({ "accountId": ACCOUNT_ID, "limit": -1 }),
            code::INVALID_PARAMS,
        ),
        (json!({ "accountId": OTHER }), code::UNKNOWN_ACCOUNT),
    ] {
        assert_eq!(
            error_code(&mut c, method::THREADS_LIST, params.clone()),
            Some(expected),
            "{params}"
        );
    }
    e.stop();
}

#[test]
fn messages_and_thread_get() {
    let e = Engine::start();
    let mut c = e.hello();
    let get = |c: &mut Client, id: &str, body: Option<bool>| -> airpost_ipc::MessagesGetResult {
        let mut p = json!({ "accountId": ACCOUNT_ID, "id": id });
        if let Some(b) = body {
            p["body"] = json!(b);
        }
        c.call_as(method::MESSAGES_GET, p).unwrap()
    };
    let r = get(&mut c, "m-1", None);
    assert_eq!(r.message["id"], "m-1");
    assert_eq!(r.body, None, "not asked for");
    assert_eq!(ids(&r.files), ["file-1"]);
    let r = get(&mut c, "m-1", Some(true));
    assert_eq!(r.body.as_deref(), Some("<p>Hello body</p>"));
    assert_eq!(get(&mut c, "m-2", Some(true)).body, None, "never fetched");
    assert_eq!(get(&mut c, "m-3", Some(true)).body, None, "fetch pending");
    assert_eq!(
        error_code(
            &mut c,
            method::MESSAGES_GET,
            json!({ "accountId": ACCOUNT_ID, "id": "nope" })
        ),
        Some(code::NOT_FOUND)
    );

    let r: airpost_ipc::ThreadsGetResult = c
        .call_as(
            method::THREADS_GET,
            json!({ "accountId": ACCOUNT_ID, "id": "t:000" }),
        )
        .unwrap();
    assert_eq!(r.thread["id"], "t:000");
    assert_eq!(ids(&r.messages), ["m-1", "m-2"]);
    assert!(r.messages.iter().all(|m| m.get("body").is_none()));
    assert_eq!(
        error_code(
            &mut c,
            method::THREADS_GET,
            json!({ "accountId": ACCOUNT_ID, "id": "t:other" })
        ),
        Some(code::NOT_FOUND),
        "another account's thread"
    );
    e.stop();
}

#[test]
fn tasks_get() {
    let e = Engine::start();
    let mut c = e.hello();
    let r: airpost_ipc::TasksGetResult = c
        .call_as(
            method::TASKS_GET,
            json!({ "accountId": ACCOUNT_ID, "id": "task-done" }),
        )
        .unwrap();
    assert_eq!(
        (r.task["id"].as_str(), r.task["status"].as_str()),
        (Some("task-done"), Some("complete"))
    );
    for id in ["task-other", "nope"] {
        assert_eq!(
            error_code(
                &mut c,
                method::TASKS_GET,
                json!({ "accountId": ACCOUNT_ID, "id": id })
            ),
            Some(code::NOT_FOUND),
            "{id}"
        );
    }
    e.stop();
}

#[test]
fn search_quotes_user_text() {
    let e = Engine::start();
    let mut c = e.hello();
    let mut search = |q: &str| -> Vec<String> {
        let r: airpost_ipc::SearchResult = c
            .call_as(
                method::SEARCH,
                json!({ "accountId": ACCOUNT_ID, "query": q }),
            )
            .unwrap();
        ids(&r.threads)
    };
    assert_eq!(search("quarterly"), ["t:001"], "only this account");
    assert_eq!(search("Quarterly REPORT"), ["t:001"]);
    assert_eq!(
        search("quarterly hello"),
        Vec::<String>::new(),
        "terms are ANDed"
    );
    assert_eq!(search(r#"say "hello" NEAR(world)"#), ["t:002"]);
    assert_eq!(search("-minus col:on"), ["t:002"]);
    for q in [
        "\"",
        "\"\"",
        "AND",
        "OR NOT",
        "*",
        "a*",
        "^x",
        "(",
        ")",
        "NEAR(",
        "{x y}:z",
        "col:on:",
        "' OR 1=1 --",
        "   ",
        "",
    ] {
        search(q);
    }
    assert!(search("AND OR").is_empty());

    let mut contacts = |q: &str| -> Vec<String> {
        let r: airpost_ipc::ContactsSearchResult = c
            .call_as(
                method::CONTACTS_SEARCH,
                json!({ "accountId": ACCOUNT_ID, "query": q }),
            )
            .unwrap();
        ids(&r.contacts)
    };
    assert_eq!(
        contacts("ann"),
        ["c-2", "c-1"],
        "by refs, no hidden or other account"
    );
    assert_eq!(contacts("ann smi"), ["c-1"]);
    assert_eq!(contacts("example.org"), ["c-2"]);
    for q in ["\"", "ann\" OR \"", "NOT", "*", "ann@", "-"] {
        contacts(q);
    }
    e.stop();
}

#[test]
fn search_grammar_and_accounts() {
    let e = Engine::start();
    let mut c = e.hello();
    let mut search = |p: Value| -> Result<Vec<String>, Option<i64>> {
        c.call_as::<airpost_ipc::SearchResult>(method::SEARCH, p)
            .map(|r| ids(&r.threads))
            .map_err(|e| e.code())
    };
    let grammar = |q: &str| json!({"query": q, "grammar": true});
    // No accountId: every account the engine holds, which isn't `OTHER`.
    assert_eq!(
        search(json!({"query": "quarterly"})),
        Ok(vec!["t:001".into()])
    );
    assert_eq!(
        search(json!({"query": "quarterly", "accounts": [ACCOUNT_ID]})),
        Ok(vec!["t:001".into()])
    );
    assert_eq!(
        search(json!({"query": "quarterly", "accounts": [OTHER]})),
        Err(Some(code::UNKNOWN_ACCOUNT))
    );
    assert_eq!(
        search(json!({"query": "x", "accountId": ACCOUNT_ID, "accounts": [ACCOUNT_ID]})),
        Err(Some(code::INVALID_PARAMS))
    );
    // The grammar: operators, fields and dates.
    assert_eq!(
        search(grammar("quarterly OR hello")),
        Ok(vec!["t:002".into(), "t:001".into()])
    );
    assert_eq!(
        search(grammar("subject:quarterly")),
        Ok(vec!["t:001".into()])
    );
    assert_eq!(
        search(grammar("body:numbers")),
        Ok(vec![]),
        "body: is a word"
    );
    assert_eq!(search(grammar("numbers NOT quarterly")), Ok(vec![]));
    assert_eq!(
        search(grammar("(quarterly OR hello) NOT minus")),
        Ok(vec!["t:001".into()])
    );
    // t:001 and t:002 last received at BASE_TS (2020-09-13 12:26:40 UTC).
    let mut dated = |q: &str, tz: &str| -> Vec<String> {
        search(json!({"query": q, "grammar": true, "tz": tz, "now": BASE_TS + 86_400}))
            .unwrap_or_else(|e| panic!("{q}: {e:?}"))
    };
    assert_eq!(
        dated("quarterly after:2020-09-13", "UTC"),
        ["t:001"],
        "after: includes its day"
    );
    assert!(dated("quarterly before:2020-09-13", "UTC").is_empty());
    assert_eq!(dated("quarterly before:today", "UTC"), ["t:001"]);
    assert!(dated("quarterly after:today", "UTC").is_empty());
    assert_eq!(dated("quarterly after:yesterday", "UTC"), ["t:001"]);
    // In Auckland (UTC+12) BASE_TS is already the 14th.
    assert!(dated("quarterly before:2020-09-14", "Pacific/Auckland").is_empty());
    assert_eq!(dated("quarterly before:2020-09-14", "UTC"), ["t:001"]);
    // A zone the engine can't read only fails the date terms; long queries run.
    let mut p = grammar("quarterly");
    p["tz"] = json!("UTC0");
    assert_eq!(search(p), Ok(vec!["t:001".into()]));
    let words = vec!["quarterly"; 200].join(" ");
    assert_eq!(search(grammar(&words)), Ok(vec!["t:001".into()]));
    let deep = vec!["quarterly"; 40].join(" NOT ");
    for (q, extra) in [
        ("after:someday", json!({})),
        ("after:yesterday", json!({"now": null})),
        ("x after:2020-09-13", json!({"tz": "Mars/Base"})),
        ("(x", json!({})),
        ("is:weird", json!({})),
        ("", json!({})),
        ("quarterly - report", json!({})),
        (deep.as_str(), json!({})),
    ] {
        let mut p = grammar(q);
        for (k, v) in extra.as_object().unwrap() {
            p[k] = v.clone();
        }
        assert_eq!(search(p.clone()), Err(Some(code::INVALID_PARAMS)), "{p}");
    }
    e.stop();
}

/// A task's local phase waiting on the write lock holds the main thread; reads on another
/// connection still answer.
#[test]
fn reads_answer_while_the_dispatcher_is_busy() {
    let e = Engine::start();
    let lock = db(e.dir.path());
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();

    let mut writer = e.hello();
    let (tx, rx) = mpsc::channel();
    let queued = std::thread::spawn(move || {
        let task = json!({ "id": "t-busy", "__cls": "NoOpTestTask", "aid": ACCOUNT_ID });
        let r = writer.call(
            method::TASK_QUEUE,
            json!({ "accountId": ACCOUNT_ID, "task": task }),
        );
        let _ = tx.send(());
        r
    });
    std::thread::sleep(Duration::from_millis(300));

    let mut reader = e.hello();
    let page = list(&mut reader, json!({ "accountId": ACCOUNT_ID, "limit": 3 }));
    assert_eq!(page.threads.len(), 3);
    assert!(
        rx.try_recv().is_err(),
        "the task's local phase is still waiting"
    );

    lock.execute_batch("ROLLBACK").unwrap();
    let r = queued.join().unwrap().unwrap();
    assert_eq!(r["status"], "remote");
    e.stop();
}

#[test]
fn hello_and_status_announce_the_features() {
    let e = Engine::start();
    let mut c = Client::connect(&e.socket).unwrap();
    c.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    let hello = c.hello("read-api-test/1").unwrap();
    for f in [
        feature::COUNTS,
        feature::SUBSCRIPTIONS,
        feature::TASKS_LIST,
        feature::METADATA_LIST,
        feature::MESSAGE_HIDDEN,
        feature::MAIL_NEW,
        feature::QUERY,
        feature::SEARCH_GRAMMAR,
    ] {
        assert!(
            hello.features.iter().any(|x| x == f),
            "{f} in {:?}",
            hello.features
        );
    }
    let status: Value = c.call(method::ENGINE_STATUS, json!({})).unwrap();
    assert_eq!(status["features"], json!(hello.features));
    e.stop();
}

#[test]
fn counts_get() {
    let e = Engine::start();
    let mut c = e.hello();
    let all: CountsGetResult = c.call_as(method::COUNTS_GET, json!({})).unwrap();
    assert_eq!(
        serde_json::to_value(&all).unwrap(),
        json!({"counts": {"f-inbox": {"unread": 2, "total": 60}}})
    );
    let mine: CountsGetResult = c
        .call_as(method::COUNTS_GET, json!({"accounts": [ACCOUNT_ID]}))
        .unwrap();
    assert_eq!(mine, all);
    assert_eq!(
        error_code(&mut c, method::COUNTS_GET, json!({"accounts": [OTHER]})),
        Some(code::UNKNOWN_ACCOUNT)
    );
    e.stop();
}

/// A message from `from` with optional `List-Unsubscribe` headers.
fn insert_list_message(
    c: &Connection,
    id: &str,
    from: (&str, &str),
    date: i64,
    unread: bool,
    unsub: Option<(&str, Option<&str>)>,
    draft: bool,
) {
    let mut data = json!({"id": id, "aid": ACCOUNT_ID, "__cls": "Message", "v": 1,
        "threadId": "t:list", "date": date, "files": [],
        "from": [{"email": from.0, "name": from.1}]});
    if let Some((list, post)) = unsub {
        data["hListUnsub"] = json!(list);
        if let Some(post) = post {
            data["hListUnsubPost"] = json!(post);
        }
    }
    c.execute(
        "INSERT INTO Message (id, accountId, version, data, date, threadId, unread, draft) \
         VALUES (?, ?, 1, ?, ?, 't:list', ?, ?)",
        params![id, ACCOUNT_ID, data.to_string(), date, unread, draft],
    )
    .unwrap();
}

#[test]
fn subscriptions_list() {
    let e = Engine::start();
    {
        let c = db(e.dir.path());
        let news = ("News@Example.com", "News");
        let web = "<https://example.com/u/1>";
        // Three from News, one without the header and one unread; the newest with the
        // header carries the one-click pair.
        insert_list_message(&c, "n1", news, BASE_TS + 10, true, None, false);
        insert_list_message(
            &c,
            "n2",
            news,
            BASE_TS + 20,
            false,
            Some((web, None)),
            false,
        );
        insert_list_message(
            &c,
            "n3",
            ("news@example.com", "News Weekly"),
            BASE_TS + 30,
            false,
            Some((
                "<mailto:u@example.com>, <https://example.com/u/3>",
                Some("List-Unsubscribe=One-Click"),
            )),
            false,
        );
        insert_list_message(
            &c,
            "s1",
            ("shop@example.com", ""),
            BASE_TS + 40,
            true,
            Some(("<mailto:stop@example.com>", None)),
            false,
        );
        // Neither a person without the header nor a draft makes a row.
        insert_list_message(
            &c,
            "p1",
            ("ann@example.com", "Ann"),
            BASE_TS,
            false,
            None,
            false,
        );
        insert_list_message(
            &c,
            "d1",
            ("me@example.com", ""),
            BASE_TS,
            false,
            Some((web, None)),
            true,
        );
    }
    let mut c = e.hello();
    let r: SubscriptionsListResult = c.call_as(method::SUBSCRIPTIONS_LIST, json!({})).unwrap();
    assert_eq!(
        serde_json::to_value(&r).unwrap(),
        json!({"subscriptions": [
            {"email": "news@example.com", "name": "News Weekly", "count": 3, "unread": 1,
             "lastReceived": BASE_TS + 30, "accounts": [ACCOUNT_ID],
             "unsubscribeAccountId": ACCOUNT_ID, "unsubscribeMessageId": "n3",
             "methods": ["one-click", "mailto", "web"]},
            {"email": "shop@example.com", "name": "", "count": 1, "unread": 1,
             "lastReceived": BASE_TS + 40, "accounts": [ACCOUNT_ID],
             "unsubscribeAccountId": ACCOUNT_ID, "unsubscribeMessageId": "s1",
             "methods": ["mailto"]},
        ]})
    );
    assert_eq!(
        error_code(
            &mut c,
            method::SUBSCRIPTIONS_LIST,
            json!({"accounts": [OTHER]})
        ),
        Some(code::UNKNOWN_ACCOUNT)
    );
    e.stop();
}

#[test]
fn tasks_list() {
    let e = Engine::start();
    let mut c = e.hello();
    let list = |c: &mut Client, p: Value| -> Vec<String> {
        let r: TasksListResult = c.call_as(method::TASKS_LIST, p).unwrap();
        ids(&r.tasks)
    };
    assert_eq!(
        list(&mut c, json!({})),
        ["task-send", "task-save", "task-done"],
        "every account the engine holds, pending first"
    );
    assert_eq!(
        list(
            &mut c,
            json!({"accountId": ACCOUNT_ID, "status": ["local", "remote"]})
        ),
        ["task-send", "task-save"]
    );
    assert_eq!(list(&mut c, json!({"status": ["complete"]})), ["task-done"]);
    assert_eq!(
        list(&mut c, json!({"class": "SendDraftTask"})),
        ["task-send"]
    );
    assert_eq!(
        list(&mut c, json!({"headerMessageId": "draft-1@x"})),
        ["task-send", "task-save"]
    );
    assert_eq!(list(&mut c, json!({"limit": 1})), ["task-send"]);
    assert_eq!(
        error_code(&mut c, method::TASKS_LIST, json!({"accountId": OTHER})),
        Some(code::UNKNOWN_ACCOUNT)
    );
    e.stop();
}

#[test]
fn metadata_list_and_hidden() {
    let e = Engine::start();
    let mut c = e.hello();
    let list = |c: &mut Client, p: Value| -> Vec<Value> {
        let r: MetadataListResult = c.call_as(method::METADATA_LIST, p).unwrap();
        r.models
    };
    let tracked = list(&mut c, json!({"pluginId": "link-tracking"}));
    assert_eq!(ids(&tracked), ["m-2", "m-1"], "newest first");
    assert!(tracked.iter().all(|m| m["hidden"] == false));
    assert_eq!(
        ids(&list(
            &mut c,
            json!({"pluginId": "link-tracking", "after": BASE_TS})
        )),
        ["m-2"]
    );
    assert_eq!(
        ids(&list(
            &mut c,
            json!({"pluginId": "send-later", "hasExpiration": true, "accounts": [ACCOUNT_ID]})
        )),
        ["m-2"]
    );
    assert!(list(
        &mut c,
        json!({"pluginId": "send-later", "expiresBefore": 1_800_000_000})
    )
    .is_empty());
    assert!(list(
        &mut c,
        json!({"pluginId": "link-tracking", "objectType": "Thread"})
    )
    .is_empty());
    for bad in [
        json!({"pluginId": ""}),
        json!({"pluginId": "x", "objectType": "Contact"}),
        json!({"pluginId": "x", "objectType": "Thread", "draft": true}),
        json!({}),
    ] {
        assert_eq!(
            error_code(&mut c, method::METADATA_LIST, bad.clone()),
            Some(code::INVALID_PARAMS),
            "{bad}"
        );
    }
    let m: MessagesGetResult = c
        .call_as(
            method::MESSAGES_GET,
            json!({"accountId": ACCOUNT_ID, "id": "m-1"}),
        )
        .unwrap();
    assert_eq!(m.message["hidden"], false);
    let t: ThreadsGetResult = c
        .call_as(
            method::THREADS_GET,
            json!({"accountId": ACCOUNT_ID, "id": "t:000"}),
        )
        .unwrap();
    assert!(t.messages.iter().all(|m| m["hidden"] == false));
    e.stop();
}

#[test]
fn query_threads_contacts_and_refusals() {
    let e = Engine::start();
    let mut c = e.hello();
    let query = |c: &mut Client, p: Value| -> QueryResult { c.call_as(method::QUERY, p).unwrap() };

    // The inbox thread list by cursor, both accounts, newest first: the same threads as
    // threads.list, plus the other account's.
    let inbox = json!({"attr": "categories", "op": "containsAny", "value": ["f-inbox"]});
    let mut cursor = String::new();
    let mut paged = Vec::new();
    loop {
        let r = query(
            &mut c,
            json!({"class": "Thread", "where": [inbox, {"attr": "inAllMail", "op": "=", "value": true}],
                   "order": [{"attr": "lastMessageReceivedTimestamp", "dir": "desc"}],
                   "limit": 25, "cursor": cursor}),
        );
        paged.extend(ids(&r.rows));
        match r.next_cursor {
            Some(Some(next)) => cursor = next,
            Some(None) => break,
            None => panic!("a cursor query answers nextCursor"),
        }
    }
    assert_eq!(paged[0], "t:other");
    let (listed, _) = list_all(
        &mut c,
        json!({"accountId": ACCOUNT_ID, "folderId": "f-inbox", "limit": 50}),
    );
    assert_eq!(paged[1..], listed[..]);

    let mine = query(
        &mut c,
        json!({"class": "Thread", "accounts": [ACCOUNT_ID], "where": inbox, "count": true}),
    );
    assert_eq!((mine.count, mine.rows.len()), (Some(60), 0));
    let some = query(
        &mut c,
        json!({"class": "Thread", "where": {"attr": "id", "op": "in", "value": ["t:000", "t:other", "nope"]},
               "idsOnly": true}),
    );
    let mut got = some.ids.unwrap();
    got.sort();
    assert_eq!(got, ["t:000", "t:other"]);

    // Contacts across accounts with plain search; hidden ones out.
    let r = query(
        &mut c,
        json!({"class": "Contact", "search": {"text": "ann", "grammar": false},
               "where": {"attr": "hidden", "op": "=", "value": false},
               "order": [{"attr": "refs", "dir": "desc"}], "limit": 10}),
    );
    assert_eq!(ids(&r.rows), ["c-4", "c-2", "c-1"]);

    // A message with its body, and `hidden` on the JSON.
    let r = query(
        &mut c,
        json!({"class": "Message", "where": {"attr": "threadId", "op": "=", "value": "t:000"},
               "include": ["body"]}),
    );
    assert_eq!(ids(&r.rows), ["m-1", "m-2"]);
    assert_eq!(r.rows[0]["body"], "<p>Hello body</p>");
    assert_eq!(
        (&r.rows[1]["body"], &r.rows[0]["hidden"]),
        (&Value::Null, &json!(false))
    );

    let r = query(
        &mut c,
        json!({"class": "Thread", "accounts": [ACCOUNT_ID],
               "search": {"text": "quarterly OR hello", "grammar": true}}),
    );
    assert_eq!(ids(&r.rows), ["t:001", "t:002"]);
    for bad in [
        json!({"class": "Thread", "search": {"text": "after:someday", "grammar": true}}),
        json!({"class": "Thread", "search": {"text": "(x", "grammar": true}}),
        json!({"class": "Contact", "search": {"text": "ann", "grammar": true}}),
    ] {
        assert_eq!(
            error_code(&mut c, method::QUERY, bad.clone()),
            Some(code::INVALID_PARAMS),
            "{bad}"
        );
    }
    for bad in [
        json!({"class": "Account"}),
        json!({"class": "Thread", "wher": []}),
        json!({"class": "Thread", "where": {"attr": "snippet", "op": "=", "value": "x"}}),
        json!({"class": "Thread", "order": [{"attr": "subject", "dir": "sideways"}]}),
    ] {
        assert_eq!(
            error_code(&mut c, method::QUERY, bad.clone()),
            Some(code::INVALID_PARAMS),
            "{bad}"
        );
    }
    assert_eq!(
        error_code(
            &mut c,
            method::QUERY,
            json!({"class": "Thread", "accounts": ["nobody"]})
        ),
        Some(code::UNKNOWN_ACCOUNT)
    );
    e.stop();
}
