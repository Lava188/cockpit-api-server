use reqwest::{redirect::Policy, Client, Method, StatusCode, Url};
use ring::digest::{digest, Digest, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{error::Error, fs, path::PathBuf, sync::Mutex, time::Duration};
use tauri::State;

const LOCAL_ORIGIN: &str = "http://127.0.0.1:3000";
const HEALTH_TIMEOUT: Duration = Duration::from_secs(4);
const HEALTH_LIMIT: usize = 8 * 1024;
const ADMIN_REQUEST_LIMIT: usize = 32 * 1024;
const ADMIN_RESPONSE_LIMIT: usize = 16 * 1024 * 1024;

#[derive(Clone, Serialize)]
pub struct Profile {
    origin: String,
    revision: u32,
}

pub struct Connection {
    client: Client,
    file: PathBuf,
    state: Mutex<ConnectionState>,
}

struct ConnectionState {
    profile: Profile,
    token_hash: Option<Digest>,
}

impl ConnectionState {
    fn recognizes(&self, token: &Digest) -> bool {
        self.token_hash
            .as_ref()
            .is_some_and(|known| known.as_ref() == token.as_ref())
    }
}

impl Connection {
    pub fn load(directory: PathBuf) -> Result<Self, reqwest::Error> {
        let file = directory.join("backend-origin.txt");
        let origin = fs::read_to_string(&file)
            .ok()
            .and_then(|saved| validate_origin(&saved).ok())
            .unwrap_or_else(|| LOCAL_ORIGIN.into());
        Ok(Self {
            client: Client::builder()
                .redirect(Policy::none())
                .retry(reqwest::retry::never())
                .no_proxy()
                .resolve("localhost", ([127, 0, 0, 1], 0).into())
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(90))
                .build()?,
            file,
            state: Mutex::new(ConnectionState {
                profile: Profile {
                    origin,
                    revision: 0,
                },
                token_hash: None,
            }),
        })
    }

    fn current(&self) -> Result<Profile, Failure> {
        self.state
            .lock()
            .map(|state| state.profile.clone())
            .map_err(|_| Failure::Local)
    }

    fn save(&self, origin: String, revision: u32) -> Result<(), Failure> {
        let mut state = self.state.lock().map_err(|_| Failure::Local)?;
        if state.profile.revision != revision {
            return Err(Failure::ProfileChanged);
        }
        let next_revision = revision.checked_add(1).ok_or(Failure::Local)?;
        let directory = self.file.parent().ok_or(Failure::Local)?;
        let pending = self
            .file
            .with_extension(format!("{}.tmp", std::process::id()));
        fs::create_dir_all(directory).map_err(|_| Failure::Local)?;
        fs::write(&pending, &origin).map_err(|_| Failure::Local)?;
        fs::rename(pending, &self.file).map_err(|_| Failure::Local)?;
        *state = ConnectionState {
            profile: Profile {
                origin,
                revision: next_revision,
            },
            token_hash: None,
        };
        Ok(())
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    InvalidOrigin,
    Unreachable,
    Tls,
    InvalidResponse,
    BackendUnavailable,
    Redirect,
    ProfileChanged,
    UnsupportedRequest,
    Local,
}

fn validate_origin(input: &str) -> Result<String, Failure> {
    let input = input.trim();
    let (scheme, rest) = input.split_once("://").ok_or(Failure::InvalidOrigin)?;
    let authority = rest.strip_suffix('/').unwrap_or(rest);
    if input.len() > 2048
        || authority.is_empty()
        || authority.ends_with(':')
        || authority.contains(['/', '\\', '?', '#', '@', '%'])
        || authority
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(Failure::InvalidOrigin);
    }
    let url = Url::parse(input).map_err(|_| Failure::InvalidOrigin)?;
    let literal_loopback = ["127.0.0.1", "localhost", "[::1]"].iter().any(|host| {
        authority == *host
            || authority
                .strip_prefix(*host)
                .is_some_and(|port| port.starts_with(':'))
    });
    if !(scheme == "https" || (scheme == "http" && literal_loopback)) || url.port() == Some(0) {
        return Err(Failure::InvalidOrigin);
    }
    Ok(url.origin().ascii_serialization())
}

fn request_failure(error: reqwest::Error) -> Failure {
    if caused_by_tls(error.source()) {
        Failure::Tls
    } else {
        Failure::Unreachable
    }
}

fn caused_by_tls(mut cause: Option<&(dyn Error + 'static)>) -> bool {
    while let Some(current) = cause {
        if current.is::<rustls::Error>() {
            return true;
        }
        // HTTP connectors can wrap a TLS failure in nested I/O errors.
        // Error::source can skip the inner I/O error itself.
        cause = current
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::get_ref)
            .map(|inner| inner as &(dyn Error + 'static))
            .or_else(|| current.source());
    }
    false
}

async fn json_body(mut response: reqwest::Response, limit: usize) -> Result<String, Failure> {
    let json = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"));
    if !json
        || response
            .content_length()
            .is_some_and(|length| length > limit as u64)
    {
        return Err(Failure::InvalidResponse);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(request_failure)? {
        if chunk.len() > limit - body.len() {
            return Err(Failure::InvalidResponse);
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| Failure::InvalidResponse)
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Health {
    Reachable,
    ReadinessUnavailable,
}

async fn probe(client: &Client, origin: &str, path: &str) -> Result<(StatusCode, Value), Failure> {
    let response = client
        .get(format!("{origin}{path}"))
        .header(reqwest::header::ACCEPT, "application/json")
        .timeout(HEALTH_TIMEOUT)
        .send()
        .await
        .map_err(request_failure)?;
    let status = response.status();
    if status.is_redirection() {
        return Err(Failure::Redirect);
    }
    if path == "/health" && status.is_server_error() {
        return Err(Failure::BackendUnavailable);
    }
    let body = json_body(response, HEALTH_LIMIT).await?;
    let parsed = serde_json::from_str(&body).map_err(|_| Failure::InvalidResponse)?;
    Ok((status, parsed))
}

async fn check(client: &Client, origin: &str) -> Result<Health, Failure> {
    let (status, health) = probe(client, origin, "/health").await?;
    if status != StatusCode::OK || health["status"] != "ok" {
        return Err(Failure::InvalidResponse);
    }
    match probe(client, origin, "/ready").await {
        Ok((StatusCode::OK, ready)) if ready["status"] == "ready" => Ok(Health::Reachable),
        Ok((StatusCode::SERVICE_UNAVAILABLE, body)) if body["error"]["type"] == "gateway_error" => {
            Ok(Health::ReadinessUnavailable)
        }
        Ok(_) => Err(Failure::InvalidResponse),
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub fn connection_profile(connection: State<'_, Connection>) -> Result<Profile, Failure> {
    connection.current()
}

#[tauri::command]
pub async fn test_connection(
    connection: State<'_, Connection>,
    origin: String,
) -> Result<Health, Failure> {
    check(&connection.client, &validate_origin(&origin)?).await
}

#[tauri::command]
pub async fn save_connection(
    connection: State<'_, Connection>,
    origin: String,
    revision: u32,
) -> Result<(), Failure> {
    let origin = validate_origin(&origin)?;
    check(&connection.client, &origin).await?;
    connection.save(origin, revision)
}

fn admin_target(
    origin: &str,
    target: &str,
    method: &Method,
    authorized: bool,
) -> Result<Url, Failure> {
    let (path, query) = target
        .split_once('?')
        .map_or((target, None), |(path, query)| (path, Some(query)));
    let path = path
        .strip_prefix("/admin/")
        .ok_or(Failure::UnsupportedRequest)?;
    let mut segments = path.split('/');
    let resource = segments.next().unwrap_or_default();
    let valid_path = segments.all(|segment| {
        !segment.is_empty()
            && segment
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    });
    let allowed = match (path, method, authorized) {
        ("auth/login", &Method::POST, false)
        | ("auth/logout", &Method::POST, true)
        | ("auth/me", &Method::GET, true) => query.is_none(),
        (_, &Method::DELETE, true) => {
            query.is_none()
                && path.strip_prefix("sources/").is_some_and(|id| {
                    id.len() == 36 && id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
                })
        }
        (_, &Method::GET | &Method::POST | &Method::PATCH, true) => matches!(
            resource,
            "allocations"
                | "api-keys"
                | "audit-actors"
                | "audit-logs"
                | "categories"
                | "customers"
                | "entitlements"
                | "fulfillment"
                | "inventory"
                | "operations"
                | "orders"
                | "payments"
                | "plans"
                | "products"
                | "sources"
        ),
        _ => false,
    };
    if !allowed
        || !valid_path
        || target.len() > 8192
        || target.contains(['#', '\\'])
        || target.chars().any(char::is_control)
    {
        return Err(Failure::UnsupportedRequest);
    }
    let mut url = Url::parse(origin).map_err(|_| Failure::InvalidOrigin)?;
    url.set_path(&format!("/admin/{path}"));
    url.set_query(query);
    Ok(url)
}

#[derive(Deserialize)]
pub struct AdminRequest {
    revision: u32,
    target: String,
    method: String,
    token: Option<String>,
    body: Option<String>,
}

#[derive(Serialize)]
pub struct AdminResponse {
    status: u16,
    body: String,
}

#[tauri::command]
pub async fn admin_request(
    connection: State<'_, Connection>,
    request: AdminRequest,
) -> Result<AdminResponse, Failure> {
    connection.send(request).await
}

impl Connection {
    async fn send(&self, request: AdminRequest) -> Result<AdminResponse, Failure> {
        let presented = request
            .token
            .as_ref()
            .map(|token| digest(&SHA256, token.as_bytes()));
        let profile = {
            let state = self.state.lock().map_err(|_| Failure::Local)?;
            if request.revision != state.profile.revision {
                return Err(Failure::ProfileChanged);
            }
            if presented
                .as_ref()
                .is_some_and(|token| !state.recognizes(token))
            {
                return Ok(AdminResponse {
                    status: 401,
                    body: "{}".into(),
                });
            }
            state.profile.clone()
        };
        let method = Method::from_bytes(request.method.as_bytes())
            .map_err(|_| Failure::UnsupportedRequest)?;
        let target = admin_target(
            &profile.origin,
            &request.target,
            &method,
            request.token.is_some(),
        )?;
        if request
            .body
            .as_ref()
            .is_some_and(|body| body.len() > ADMIN_REQUEST_LIMIT || method == Method::GET)
        {
            return Err(Failure::UnsupportedRequest);
        }
        let mut message = self
            .client
            .request(method, target)
            .header(reqwest::header::ACCEPT, "application/json")
            .header(reqwest::header::CACHE_CONTROL, "no-store");
        if let Some(token) = request.token {
            message = message.bearer_auth(token);
        }
        if let Some(body) = request.body {
            message = message
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(body);
        }
        let response = message.send().await.map_err(request_failure)?;
        let status = response.status();
        if status.is_redirection() {
            return Err(Failure::Redirect);
        }
        // Preserve permission and expiry status even if a reverse proxy supplied an error page.
        let body = match json_body(response, ADMIN_RESPONSE_LIMIT).await {
            Ok(body) => body,
            Err(Failure::InvalidResponse)
                if status.is_client_error() || status.is_server_error() =>
            {
                "{}".into()
            }
            Err(error) => return Err(error),
        };
        let parsed = serde_json::from_str::<Value>(&body);
        if parsed.is_err() && status.is_success() {
            return Err(Failure::InvalidResponse);
        }
        let mut state = self.state.lock().map_err(|_| Failure::Local)?;
        if request.revision != state.profile.revision {
            return Err(Failure::ProfileChanged);
        }
        if status.is_success() && request.target == "/admin/auth/login" {
            let parsed = parsed.as_ref().map_err(|_| Failure::InvalidResponse)?;
            let token = parsed["token"]
                .as_str()
                .filter(|token| !token.is_empty())
                .ok_or(Failure::InvalidResponse)?;
            state.token_hash = Some(digest(&SHA256, token.as_bytes()));
        }
        if presented
            .as_ref()
            .is_some_and(|token| state.recognizes(token))
            && (status == StatusCode::UNAUTHORIZED
                || (status.is_success() && request.target == "/admin/auth/logout"))
        {
            state.token_hash = None;
        }
        Ok(AdminResponse {
            status: status.as_u16(),
            body: if parsed.is_ok() { body } else { "{}".into() },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        thread,
    };

    #[test]
    fn recognizes_tls_certificate_failures_wrapped_by_http_connectors() {
        let certificate_error =
            rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer);
        let wrapped = std::io::Error::other(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            certificate_error,
        ));
        assert!(caused_by_tls(Some(&wrapped)));
        assert!(!caused_by_tls(Some(&std::io::Error::from(
            std::io::ErrorKind::ConnectionRefused
        ))));
    }

    fn server(responses: Vec<(&'static str, String)>) -> (String, thread::JoinHandle<Vec<String>>) {
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", socket.local_addr().unwrap());
        let worker = thread::spawn(move || {
            let mut requests = Vec::new();
            for (headers, body) in responses {
                let (mut stream, _) = socket.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&stream);
                let mut request = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                    request.push_str(&line);
                }
                requests.push(request.to_ascii_lowercase());
                write!(stream, "HTTP/1.1 {headers}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
            requests
        });
        (origin, worker)
    }

    #[test]
    fn healthy_backend_with_gateway_off_uses_credential_free_checks() {
        let (origin, worker) = server(vec![
            ("200 OK", r#"{"status":"ok"}"#.into()),
            (
                "503 Service Unavailable",
                r#"{"error":{"type":"gateway_error"}}"#.into(),
            ),
        ]);
        let connection = Connection::load(std::env::temp_dir()).unwrap();
        let result = tauri::async_runtime::block_on(check(&connection.client, &origin));
        assert!(matches!(result, Ok(Health::ReadinessUnavailable)));
        let requests = worker.join().unwrap();
        assert!(requests[0].starts_with("get /health "));
        assert!(requests[1].starts_with("get /ready "));
        assert!(requests
            .iter()
            .all(|request| !request.contains("authorization:")));
    }

    #[test]
    fn native_transport_rejects_redirects_and_tokens_from_another_profile() {
        let (origin, worker) = server(vec![
            ("201 Created", r#"{"token":"fixture-origin-token"}"#.into()),
            (
                "307 Temporary Redirect\r\nLocation: http://127.0.0.1:1/admin/customers",
                "{}".into(),
            ),
        ]);
        let directory =
            std::env::temp_dir().join(format!("shop-tns-native-test-{}", std::process::id()));
        let connection = Connection::load(directory.clone()).unwrap();
        connection.save(origin, 0).unwrap();
        tauri::async_runtime::block_on(async {
            let login = AdminRequest {
                revision: 1,
                target: "/admin/auth/login".into(),
                method: "POST".into(),
                token: None,
                body: None,
            };
            assert_eq!(connection.send(login).await.unwrap().status, 201);
            let authenticated = |revision| AdminRequest {
                revision,
                target: "/admin/customers".into(),
                method: "GET".into(),
                token: Some("fixture-origin-token".into()),
                body: None,
            };
            assert!(matches!(
                connection.send(authenticated(1)).await,
                Err(Failure::Redirect)
            ));
            connection.save("http://127.0.0.1:1".into(), 1).unwrap();
            assert!(matches!(
                connection.send(authenticated(1)).await,
                Err(Failure::ProfileChanged)
            ));
            assert_eq!(connection.send(authenticated(2)).await.unwrap().status, 401);
        });
        let requests = worker.join().unwrap();
        assert!(!requests[0].contains("authorization:"));
        assert!(requests[1].contains("authorization: bearer fixture-origin-token"));
        fs::remove_file(&connection.file).unwrap();
        fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn only_accepts_explicit_origins() {
        for input in [
            LOCAL_ORIGIN,
            "http://localhost",
            "http://[::1]:3000",
            "https://admin.example.test:8443/",
        ] {
            assert!(validate_origin(input).is_ok(), "{input}");
        }
        for input in [
            "http://192.0.2.10:3000",
            "http://127.1",
            "https://@example.test",
            "https://u:p@example.test",
            "https://example.test/a/..",
            "https://example.test?",
            "https://example.test/#",
            "file:///tmp",
            "https://example.test:0",
            "https://example.test\\other",
            "https://example.test:",
        ] {
            assert_eq!(
                validate_origin(input),
                Err(Failure::InvalidOrigin),
                "{input}"
            );
        }
    }

    #[test]
    fn transport_accepts_admin_paths_and_rejects_other_destinations() {
        let target = admin_target(
            LOCAL_ORIGIN,
            "/admin/operations/usage?search=hello+world&from=2026-12-04T00%3A00%3A00Z",
            &Method::GET,
            true,
        )
        .unwrap();
        assert_eq!(target.as_str(), format!("{LOCAL_ORIGIN}/admin/operations/usage?search=hello+world&from=2026-12-04T00%3A00%3A00Z"));
        for target in [
            "https://elsewhere.test/admin/customers",
            "//elsewhere.test/admin/orders",
            "/health",
            "/v1/responses",
            "/admin/customers/../../health",
            "/admin/customers/%2e%2e/health",
            "/admin/customers%2f..%2fhealth",
            "/admin/customers\\health",
            "/admin/customers#health",
            "/admin/auth/login",
            "/admin/unknown",
        ] {
            assert_eq!(
                admin_target(LOCAL_ORIGIN, target, &Method::GET, true),
                Err(Failure::UnsupportedRequest),
                "{target}"
            );
        }
        assert!(admin_target(LOCAL_ORIGIN, "/admin/auth/login", &Method::POST, false).is_ok());
        assert!(admin_target(LOCAL_ORIGIN, "/admin/auth/login", &Method::POST, true).is_err());
        assert!(admin_target(LOCAL_ORIGIN, "/admin/customers", &Method::GET, false).is_err());
        assert!(admin_target(LOCAL_ORIGIN, "/admin/customers", &Method::DELETE, true).is_err());
        assert!(admin_target(
            LOCAL_ORIGIN,
            "/admin/sources/71d3875a-e36a-4ecd-a440-97bcfbde91c3",
            &Method::DELETE,
            true
        )
        .is_ok());
    }

    #[test]
    fn saving_a_new_profile_fences_in_flight_requests_and_forgets_its_token() {
        let directory =
            std::env::temp_dir().join(format!("shop-tns-profile-test-{}", std::process::id()));
        let connection = Connection::load(directory.clone()).unwrap();
        let current = connection.current().unwrap();
        let token_hash = digest(&SHA256, b"synthetic-fixture-token");
        connection.state.lock().unwrap().token_hash = Some(token_hash);
        let next = String::from("https://next.example.test");
        connection.save(next.clone(), current.revision).unwrap();
        let updated = connection.current().unwrap();
        assert_ne!(current.revision, updated.revision);
        assert!(!connection.state.lock().unwrap().recognizes(&token_hash));
        assert_eq!(
            connection.save(current.origin, current.revision),
            Err(Failure::ProfileChanged)
        );
        assert_eq!(fs::read_to_string(&connection.file).unwrap(), next);
        fs::remove_file(&connection.file).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}
