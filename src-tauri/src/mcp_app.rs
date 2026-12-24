//! The pages MCP Apps ship (SEP-1865), each shown in a frame. A scheme of their own gives each the
//! content security policy its server declared: a page written into the frame would get
//! Graysense's, which lets in nothing from outside.

use serde_json::Value;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::{AppHandle, Manager, UriSchemeResponder};

use crate::commands::CoreState;

/// `http://mcp-app.localhost/<view>` on Windows, `mcp-app://localhost/<view>` elsewhere.
pub const SCHEME: &str = "mcp-app";

/// Answer a frame asking for its page.
pub fn serve(app: &AppHandle, request: &Request<Vec<u8>>, responder: UriSchemeResponder) {
    let view = request.uri().path().trim_start_matches('/').parse::<u64>().ok();
    let app = app.clone();
    // Off the main thread: the core may be waiting for it.
    std::thread::spawn(move || {
        let page = view.and_then(|view| {
            let state = app.try_state::<CoreState>()?;
            let core = state.0.lock();
            core.app_view(view).map(|a| (document(&a.html), policy(&a.meta)))
        });
        responder.respond(match page {
            Some((html, policy)) => respond(StatusCode::OK, &policy, html),
            None => respond(StatusCode::NOT_FOUND, "default-src 'none'", String::new()),
        });
    });
}

fn respond(status: StatusCode, policy: &str, html: String) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, policy)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::CACHE_CONTROL, "no-store")
        .body(html.into_bytes())
        .unwrap_or_default()
}

/// A page without a head may be just a piece of one.
fn document(html: &str) -> String {
    let whole = html.to_ascii_lowercase().contains("<head");
    if whole { html.to_owned() } else { format!("<!doctype html><html><body>{html}</body></html>") }
}

/// What the page may load and reach: nothing but what's in it and the domains in its resource's
/// metadata. It's sandboxed wherever it opens, so it never has an origin to act for.
fn policy(meta: &Value) -> String {
    let csp = &meta["ui"]["csp"];
    let domains = |key: &str| -> String {
        let list = csp[key].as_array().map(Vec::as_slice).unwrap_or_default();
        // One that could end the directive, or the policy, isn't a domain.
        let safe = |s: &&str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_graphic() && !b";,'\"".contains(&b));
        list.iter().filter_map(Value::as_str).filter(safe).collect::<Vec<_>>().join(" ")
    };
    let or_none = |s: String| if s.is_empty() { "'none'".to_owned() } else { s };
    let (resources, connect, frames) = (domains("resourceDomains"), or_none(domains("connectDomains")), or_none(domains("frameDomains")));
    [
        "default-src 'none'".to_owned(),
        format!("script-src 'unsafe-inline' 'unsafe-eval' blob: {resources}"),
        format!("style-src 'unsafe-inline' {resources}"),
        format!("img-src data: blob: {resources}"),
        format!("font-src data: {resources}"),
        format!("media-src data: blob: {resources}"),
        format!("connect-src {connect}"),
        format!("frame-src {frames}"),
        "base-uri 'none'".to_owned(),
        "form-action 'none'".to_owned(),
        "sandbox allow-scripts allow-forms".to_owned(),
    ]
    .map(|d| d.trim_end().to_owned())
    .join("; ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_app_reaches_only_the_domains_its_server_declared() {
        let shut = policy(&Value::Null);
        assert!(shut.contains("connect-src 'none'; frame-src 'none'") && shut.contains("script-src 'unsafe-inline' 'unsafe-eval' blob:;"), "{shut}");
        assert!(shut.ends_with("sandbox allow-scripts allow-forms"));
        let open = policy(&json!({ "ui": { "csp": {
            "resourceDomains": ["https://cdn.example.com", "https://fonts.example.com"],
            "connectDomains": ["https://api.example.com"],
            // None of these may add a directive, a keyword or another policy.
            "frameDomains": ["https://a.example; script-src *", "'self'", "https://b.example,default-src *", "", 7, "https://é.example\r\nx: y"],
        } } }));
        assert!(open.contains("img-src data: blob: https://cdn.example.com https://fonts.example.com;"), "{open}");
        assert!(open.contains("connect-src https://api.example.com; frame-src 'none';"), "{open}");
        assert!(tauri::http::HeaderValue::from_str(&open).is_ok());
    }

    #[test]
    fn a_page_is_served_as_it_is_and_a_piece_of_one_in_a_page() {
        let page = "<!DOCTYPE html><html><HEAD><title>Chart</title></HEAD><body></body></html>";
        assert_eq!(document(page), page);
        assert_eq!(document("<p>Hi</p>"), "<!doctype html><html><body><p>Hi</p></body></html>");
        let response = respond(StatusCode::OK, &policy(&Value::Null), document(page));
        assert_eq!((response.status(), response.body().len()), (StatusCode::OK, page.len()));
        assert!(response.headers().contains_key(header::CONTENT_SECURITY_POLICY));
    }
}
