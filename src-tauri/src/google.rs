//! Google requires the system browser, not the desktop WebView. Open a one-shot
//! loopback page. Only its original socket can return the Google ID token, even
//! if the port is later re-used. Firebase in the WebView validates the token.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::Html;
use axum::{Router, routing::get};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use uuid::Uuid;

#[derive(Default)]
pub struct BrowserLogin(Mutex<Option<(String, oneshot::Sender<()>)>>);

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebConfig {
    project_id: String,
    api_key: String,
    app_id: String,
}

#[tauri::command]
pub fn cancel_google_sign_in(login: tauri::State<'_, BrowserLogin>, request: String) {
    login.0.lock().take_if(|(id, _)| *id == request);
}

#[tauri::command]
pub async fn remote_google_sign_in(login: tauri::State<'_, BrowserLogin>, request: String, config: WebConfig) -> Result<String, &'static str> {
    let (cancel, cancelled) = oneshot::channel();
    *login.0.lock() = Some((request.clone(), cancel));
    let result = tokio::select! {
        _ = cancelled => Err("cancelled"),
        _ = tokio::time::sleep(Duration::from_secs(180)) => Err("timeout"),
        result = sign_in(config, |url| tauri_plugin_opener::open_url(url, None::<&str>).is_ok()) => result,
    };
    cancel_google_sign_in(login, request);
    result
}

async fn sign_in(config: WebConfig, launch: impl FnOnce(&str) -> bool) -> Result<String, &'static str> {
    let project = &config.project_id;
    if project.is_empty() || !project.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("configuration");
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|_| "listen")?;
    let host = listener.local_addr().map_err(|_| "listen")?.to_string();
    let origin = format!("http://{host}");
    let state = Uuid::new_v4().simple().to_string();
    let url = format!("{origin}/#{state}");
    let nonce = Uuid::new_v4().simple().to_string();
    let emulator = if cfg!(debug_assertions) && project == "demo-graysense" { "http://127.0.0.1:9099" } else { "" };
    let csp = format!(
        "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; \
         style-src 'unsafe-inline'; script-src 'nonce-{nonce}' https://www.gstatic.com/firebasejs/ https://apis.google.com; \
         frame-src https://{project}.web.app {emulator}; connect-src ws://{host} https://identitytoolkit.googleapis.com https://securetoken.googleapis.com {emulator}"
    );
    let page = include_str!("google.html")
        .replace("__NONCE__", &nonce)
        .replace("__GOOGLE_MARK__", include_str!("../../public/google.svg"));
    let page_host = host.clone();
    let config = serde_json::to_string(&config).map_err(|_| "configuration")?;
    let (send, receive) = oneshot::channel();
    let ticket = Arc::new(Mutex::new(Some(send)));
    let app = Router::new()
        .route("/", get(move |headers: HeaderMap| async move {
            if headers.get(header::HOST).is_none_or(|h| h != page_host.as_str()) {
                return Err(StatusCode::FORBIDDEN);
            }
            Ok(([
                (header::CACHE_CONTROL, "no-store".to_owned()),
                (header::REFERRER_POLICY, "no-referrer".to_owned()),
                (header::CONTENT_SECURITY_POLICY, csp),
            ], Html(page)))
        }))
        .route("/sign-in", get(move |headers: HeaderMap, ws: WebSocketUpgrade| async move {
            let ws = ws.protocols([state]).max_message_size(16 * 1024).max_frame_size(16 * 1024);
            if headers.get(header::HOST).is_none_or(|h| h != host.as_str())
                || headers.get(header::ORIGIN).is_none_or(|h| h != origin.as_str())
                || ws.selected_protocol().is_none()
            {
                return Err(StatusCode::FORBIDDEN);
            }
            let mut send = ticket.lock().take().ok_or(StatusCode::GONE)?;
            Ok(ws.on_upgrade(move |mut socket| async move {
                if socket.send(Message::Text(config.into())).await.is_err() {
                    return;
                }
                tokio::select! {
                    _ = send.closed() => (),
                    message = socket.recv() => {
                        if let Some(Ok(Message::Text(id_token))) = message
                            && !id_token.is_empty()
                            && send.send(id_token.to_string()).is_ok()
                        {
                            let _ = socket.send(Message::Text("done".into())).await;
                        }
                    }
                }
            }))
        }));
    if !launch(&url) {
        return Err("open");
    }
    tokio::select! {
        _ = axum::serve(listener, app) => Err("listen"),
        result = receive => result.map_err(|_| "cancelled"),
    }
}

#[tokio::test]
async fn only_the_original_sign_in_tab_can_complete_the_handoff() {
    use tungstenite::{Message, client::IntoClientRequest};

    let config = WebConfig { project_id: "demo-graysense".into(), api_key: "demo".into(), app_id: "demo".into() };
    let (open, opened) = oneshot::channel();
    let login = sign_in(config, |url| open.send(url.to_owned()).is_ok());
    let browser = async {
        let url = opened.await.unwrap();
        tokio::task::spawn_blocking(move || {
            let (origin, state) = url.split_once("/#").unwrap();
            assert!(origin.starts_with("http://127.0.0.1:"));
            let connect = |from: &str, protocol: &str| {
                let mut req = format!("{}/sign-in", origin.replace("http:", "ws:")).into_client_request().unwrap();
                req.headers_mut().insert(header::ORIGIN, from.parse().unwrap());
                req.headers_mut().insert(header::SEC_WEBSOCKET_PROTOCOL, protocol.parse().unwrap());
                tungstenite::connect(req)
            };
            assert!(connect(origin, "stale").is_err());
            assert!(connect("https://example.test", state).is_err());
            let (mut tab, _) = connect(origin, state).unwrap();
            assert!(tab.read().unwrap().into_text().unwrap().contains("demo-graysense"));
            assert!(connect(origin, state).is_err());
            tab.send(Message::text("test-credential")).unwrap();
            assert_eq!(tab.read().unwrap(), Message::text("done"));
        }).await.unwrap();
    };
    let (credential, ()) = tokio::time::timeout(Duration::from_secs(10), async { tokio::join!(login, browser) }).await.unwrap();
    assert_eq!(credential.as_deref(), Ok("test-credential"));
}
