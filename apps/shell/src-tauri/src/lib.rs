//! The Shell: Ersa's window (ARCH-CORE, Shell). It owns the webview and the
//! connection to Core, and has no business logic.
//!
//! - [`launch`]: attach to the user's running Core, or start one.
//! - [`bridge`]: the connection itself, which the Interface reaches through
//!   two commands:
//!   - `core_attach { events }` attaches (launching Core if needed),
//!     completes the handshake, and returns `{ how: "attached" | "launched",
//!     hello, label? }`, where `hello` is Core's `core.hello` result and
//!     `label` names the endpoint when it is not the user's own (see
//!     [`run`]). Attaching again
//!     while connected returns the same handshake. `events` is a channel the
//!     Interface creates before calling; from then on it receives, in order,
//!     `{ kind: "notification", method, params }` for each notification Core
//!     sends and `{ kind: "lost", reason }` when the connection drops. A
//!     later attach's channel replaces it.
//!   - `core_request { method, params }` sends one Core API request and
//!     returns its result, or a [`bridge::BridgeError`].
//! - Closing and quitting (FLOW-CLOSE-AND-QUIT): closing the window hides
//!   it to the tray icon. Quit, from the tray icon's menu, emits
//!   `quit-requested` to the window, whose Interface calls
//!   `shell_quit_heard` at once, asks the user to confirm when sessions are
//!   busy (or when it cannot count them), and then calls `shell_quit`. A
//!   label-attached window, or one that does not say it heard within
//!   [`QUIT_HEARD_LIMIT`], quits at once. `shell_show` shows the window for
//!   the confirmation and returns whether it was hidden; `shell_hide` puts it
//!   back when the user cancels.
//! - Coming back (FLOW-NEW-SESSION-R50): each time the Shell shows the
//!   window, and each time the window takes the focus, it emits
//!   `window-back` to the window, whose Interface reads the host's backends
//!   again while the new-session screen shows. The Shell says so itself: a
//!   hidden window's page never learns it was hidden, and a window shown
//!   without the foreground never takes the focus.
//! - `shell_open_link { url }` opens a link from the agent's words in the
//!   system's default handler, only when its scheme is `http`, `https` or
//!   `mailto` (FLOW-READ-TRANSCRIPT-R03).
//! - `shell_open_diagnostic_log` opens the diagnostic log's file in the
//!   system's app for it, or answers why it could not ([`diagnostic_log`],
//!   FLOW-READ-RAW-LOG-R13). It takes no path: only the Shell knows it.
//!   - [`opener`]: handing a link or the log's file to the operating
//!     system, which opens it in the app it uses for it.
//!   - [`quit`]: shutting Core down, and ending it when it will not stop.
//!   - [`startup`]: which Core a build reaches, and its window's claim.
//!   - [`instance`]: one Shell per user; a second launch shows the first's
//!     window.

pub mod bridge;
pub mod diagnostic_log;
pub mod instance;
pub mod launch;
pub mod opener;
pub mod process;
pub mod quit;
pub mod startup;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::ipc::Channel;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::Url;
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, Runtime, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tokio::sync::Mutex;

use bridge::{BridgeError, CoreLink, LinkEvent, LinkOptions};
use launch::CoreLocation;
use process::CoreProcess;

/// Where the Interface's events go: the channel of the latest `core_attach`.
type Sink = Arc<std::sync::Mutex<Option<Channel<Value>>>>;

/// What the Shell keeps between commands.
struct Shell {
    /// Where Core is, or why we could not work that out.
    location: Result<CoreLocation, String>,
    /// The endpoint's label when the window attaches to a labelled endpoint
    /// instead of the user's own; told to the Interface so it can say so.
    label: Option<String>,
    /// The open connection, if any. An async mutex because attaching holds it
    /// across the launch, so two attaches never launch two Cores.
    link: Mutex<Option<Arc<CoreLink>>>,
    sink: Sink,
    /// Set once Quit has begun, so a second Quit does not start another,
    /// and the Interface does not attach (and launch Core) again meanwhile.
    quitting: AtomicBool,
    /// How many Quits the tray has passed to the Interface, and the count
    /// when the Interface last said it heard one.
    quit_asked: AtomicU64,
    quit_heard: AtomicU64,
    /// The Core this Shell launched, if it did, for Quit to end when that
    /// Core wedges where its endpoint cannot say which process it is.
    launched: std::sync::Mutex<Option<CoreProcess>>,
}

/// How long the Interface has to say it heard a Quit before the Shell
/// quits without it: a window whose script is stuck must not make Quit
/// do nothing.
pub const QUIT_HEARD_LIMIT: Duration = Duration::from_secs(5);

/// How long Core's client (`ersa_core::connect`) waits for a busy pipe
/// before it gives up; Core keeps the value private.
const CORE_CONNECT_DEADLINE: Duration = Duration::from_secs(5);

#[tauri::command]
async fn core_attach(
    shell: State<'_, Shell>,
    events: Channel<Value>,
) -> Result<Value, BridgeError> {
    // Replace the sink before anything else, so nothing Core sends from here
    // on is lost or delivered to an Interface that no longer listens.
    *shell.sink.lock().expect("sink lock") = Some(events);
    let quitting = || {
        shell
            .quitting
            .load(Ordering::SeqCst)
            .then(|| BridgeError::unavailable("Ersa is quitting."))
    };
    // After Quit, the Interface sees its connection drop and attaches again;
    // that must never launch a new Core behind the one shutting down.
    if let Some(refused) = quitting() {
        return Err(refused);
    }
    let mut link = shell.link.lock().await;
    if let Some(refused) = quitting() {
        return Err(refused);
    }
    let reply = |how: &str, hello: &Value| {
        let mut reply = json!({ "how": how, "hello": hello });
        if let Some(label) = &shell.label {
            reply["label"] = json!(label);
        }
        reply
    };
    if let Some(open) = link.as_ref().filter(|l| !l.is_closed()) {
        return Ok(reply("attached", open.hello()));
    }
    let location = shell.location.as_ref().map_err(BridgeError::unavailable)?;
    let (stream, how, pid) = launch::attach_or_launch_tracked(location)
        .await
        .map_err(|e| BridgeError::unavailable(e.to_string()))?;
    if let Some(core) = pid.and_then(|pid| CoreProcess::open(pid).ok()) {
        *shell.launched.lock().expect("launched lock") = Some(core);
    }
    let sink = Arc::clone(&shell.sink);
    let options = LinkOptions {
        probe_endpoint: Some(location.endpoint.clone()),
        timeout: None,
    };
    let opened = CoreLink::open(stream, options, move |event| {
        let message = match event {
            LinkEvent::Notification { method, params } => {
                json!({ "kind": "notification", "method": method, "params": params })
            }
            LinkEvent::Closed { reason } => json!({ "kind": "lost", "reason": reason }),
        };
        if let Some(channel) = sink.lock().expect("sink lock").as_ref() {
            // Fails only when the webview is gone; nobody is left to tell.
            let _ = channel.send(message);
        }
    })
    .await?;
    let reply = reply(how.as_str(), opened.hello());
    *link = Some(Arc::new(opened));
    Ok(reply)
}

#[tauri::command]
async fn core_request(
    shell: State<'_, Shell>,
    method: String,
    params: Option<Value>,
) -> Result<Value, BridgeError> {
    // Clone the link out so the lock is not held while Core answers.
    let link = shell.link.lock().await.clone();
    let link = link.ok_or_else(|| BridgeError::unavailable("Ersa isn't connected."))?;
    link.request(&method, params).await
}

/// Shows the window, for the Interface's quit confirmation; whether it was
/// hidden before.
#[tauri::command]
fn shell_show(app: AppHandle) -> bool {
    let hidden = app
        .get_webview_window(WINDOW)
        .is_some_and(|window| !window.is_visible().unwrap_or(true));
    show_window(&app);
    hidden
}

/// Hides the window again, when the user cancels a quit the window was
/// shown for (FLOW-CLOSE-AND-QUIT-R04: everything stays as it was).
#[tauri::command]
fn shell_hide(app: AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.hide();
    }
}

/// The Interface has received `quit-requested` and will answer it.
#[tauri::command]
fn shell_quit_heard(shell: State<'_, Shell>) {
    let asked = shell.quit_asked.load(Ordering::SeqCst);
    shell.quit_heard.fetch_max(asked, Ordering::SeqCst);
}

/// Opens a link the user chose in the agent's words in the system's default
/// handler (FLOW-READ-TRANSCRIPT-R03). The Interface opens only openable
/// links; the scheme is checked again here, so nothing else the window sends
/// reaches the system.
#[tauri::command]
fn shell_open_link(url: String) -> Result<(), String> {
    let url = openable_link(&url)
        .ok_or_else(|| format!("Ersa opens only web and email links, not {url}"))?;
    open_in_browser(&url);
    Ok(())
}

/// `url` parsed, when it is a link Ersa may open: a web address or an email
/// address. Any other scheme (a file, a script, another app's) is refused.
///
/// The system gives the address to the browser or the mail app on that
/// app's command line, often inside quotes, where a `"` or a space would
/// end the address and start an argument of the link's own. A parsed web
/// address never holds either (parsing escapes them); an email address can,
/// so they are escaped here as its own rules ask (RFC 6068), which keeps
/// what it means.
fn openable_link(url: &str) -> Option<Url> {
    let url = Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https" | "mailto") {
        return None;
    }
    let text = url.as_str();
    if !text.contains(['"', ' ']) {
        return Some(url);
    }
    Url::parse(&text.replace('"', "%22").replace(' ', "%20")).ok()
}

/// Opens the diagnostic log in the system's app for it, or answers why it
/// could not, in the user's terms (FLOW-READ-RAW-LOG-R13). The Interface
/// names no file: the Shell opens only the one its Core writes to.
///
/// Asynchronous, so the window's thread does not wait while the system
/// hands the file over.
#[tauri::command]
async fn shell_open_diagnostic_log(shell: State<'_, Shell>) -> Result<(), String> {
    let log = diagnostic_log::log_file(&shell.location, shell.label.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || open_diagnostic_log(&log))
        .await
        .map_err(|e| e.to_string())?
}

/// Opens the diagnostic log's file `log` with the system's opener, and waits
/// until the system has it (FLOW-READ-RAW-LOG-R13).
fn open_diagnostic_log(log: &std::path::Path) -> Result<(), String> {
    diagnostic_log::open_file(log, |path| opener::system_open(path.as_os_str()).wait())
}

/// Quits: called by the Interface once the user has confirmed, or when
/// there was nothing to confirm.
#[tauri::command]
async fn shell_quit(app: AppHandle) -> Result<(), ()> {
    quit_now(&app).await;
    Ok(())
}

/// The window's name, as built in [`run`].
pub const WINDOW: &str = "main";

/// What the window hears each time it is shown or takes the focus.
pub const WINDOW_BACK: &str = "window-back";

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        // Said even when Windows refuses the focus, as it may to a process
        // that is not in the foreground.
        let _ = app.emit_to(WINDOW, WINDOW_BACK, ());
    }
}

/// Quit from the tray icon's menu. The window decides whether to confirm
/// first (FLOW-CLOSE-AND-QUIT-R04), and asks also when it cannot count the
/// sessions. A window attached to a labelled endpoint stops no session, so
/// it quits at once.
async fn quit_requested(app: AppHandle) {
    let shell = app.state::<Shell>();
    if shell.label.is_some() {
        return quit_now(&app).await;
    }
    let mine = shell.quit_asked.fetch_add(1, Ordering::SeqCst) + 1;
    if app.emit_to(WINDOW, "quit-requested", ()).is_err() {
        return quit_now(&app).await;
    }
    tokio::time::sleep(QUIT_HEARD_LIMIT).await;
    if shell.quit_heard.load(Ordering::SeqCst) < mine {
        eprintln!("ersa: quit: the window did not answer; quitting without it");
        quit_now(&app).await;
    }
}

/// Shuts Core down and exits once it has stopped (FLOW-CLOSE-AND-QUIT-R03,
/// R06). A window attached to a labelled endpoint leaves that Core running:
/// someone else started it (FLOW-CLOSE-AND-QUIT, Development).
async fn quit_now(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if shell.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    // Let go of the Interface's connection first: Core closes it anyway. An
    // attach in progress, perhaps launching Core, is let finish, so the Core
    // it launches is the one shut down below; later attaches are refused.
    // As long as an attach can take: the launch, then the handshake, with
    // each of its two connects waiting out a busy pipe. The window stays
    // until then, so a Quit held up by a slow attach is not invisible.
    let attach_limit = launch::START_TIMEOUT
        + bridge::REQUEST_TIMEOUT
        + bridge::PROBE_TIMEOUT
        + CORE_CONNECT_DEADLINE * 2;
    if let Ok(mut link) = tokio::time::timeout(attach_limit, shell.link.lock()).await {
        link.take();
    }
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.hide();
    }
    if let Some(endpoint) =
        quit::endpoint_to_stop(shell.label.as_deref(), shell.location.as_ref().ok())
    {
        // Bounded as a whole, so nothing in it can keep the app from exiting.
        let limit = quit::QUIT_LIMIT + quit::KILL_WAIT * 2;
        let launched = shell.launched.lock().expect("launched lock").take();
        let stopping = quit::shut_down(endpoint, quit::QUIT_LIMIT, launched);
        match tokio::time::timeout(limit, stopping).await {
            Ok(Ok(stopped)) => eprintln!("ersa: quit: {stopped:?}"),
            Ok(Err(e)) => eprintln!("ersa: quit: {e}"),
            Err(_) => eprintln!("ersa: quit: Core did not stop within {limit:?}"),
        }
    }
    app.exit(0);
}

/// The tray icon: a click shows the window, and its menu shows the window
/// or quits.
fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show Ersa", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Ersa", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let mut tray = TrayIconBuilder::with_id("ersa")
        .tooltip("Ersa")
        .menu(&menu)
        // The menu is for the right button; the left one shows the window.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_window(app),
            "quit" => {
                tauri::async_runtime::spawn(quit_requested(app.clone()));
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Whether the window may show `url`: only the app's own pages. The bundled
/// app is served from `tauri://localhost` (`http://tauri.localhost` on
/// Windows); a debug build also loads Vite's dev server on localhost.
fn is_app_origin(url: &Url) -> bool {
    let bundled = matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    );
    let dev_server = url.scheme() == "http" && url.host_str() == Some("localhost");
    bundled || (cfg!(debug_assertions) && dev_server)
}

/// Keeps the window on the app: any other http(s) page opens in the user's
/// browser instead, and anything else is refused.
fn guard_navigation(url: &Url) -> bool {
    if is_app_origin(url) {
        return true;
    }
    if matches!(url.scheme(), "http" | "https") {
        open_in_browser(url);
    }
    false
}

/// Hands `url` to the operating system's default handler for its scheme: the
/// browser for http(s), the mail app for mailto ([`opener`]). The URL is
/// already parsed and its scheme checked.
///
/// Not waited on, so the window never waits for the hand-off. No one is
/// told if it fails: the system says so itself when it has no app for the
/// address.
fn open_in_browser(url: &Url) {
    drop(opener::system_open(std::ffi::OsStr::new(url.as_str())));
}

/// Whether a label-attached debug window opens without taking focus, from
/// `ERSA_BACKGROUND=1`: the live checks set it so a run does not pull the
/// owner away from what they are doing. A window the user opens takes focus.
fn opens_unfocused(label: Option<&str>, background: Option<&str>) -> bool {
    label.is_some() && background == Some("1")
}

/// Runs the app until it exits, and returns its exit code. Closing the
/// window keeps it and calls `hide` with it: the tray icon stays, and Core
/// and the sessions keep running (FLOW-CLOSE-AND-QUIT-R01). Only Quit, from
/// the tray icon's menu, ends the app ([`quit_now`]).
///
/// [`run`] passes [`hide_window`]. Generic over Tauri's runtime, and taking
/// the hide, so tests/close_and_quit.rs runs it whole in Tauri's mock
/// runtime, which cannot say whether a window is visible, and watches the
/// hide it is given.
pub fn run_app<R: Runtime>(app: tauri::App<R>, hide: impl Fn(&WebviewWindow<R>) + 'static) -> i32 {
    app.run_return(move |app, event| match &event {
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } => {
            // Without this the window closes, and closing the last window
            // exits.
            api.prevent_close();
            if let Some(window) = app.get_webview_window(label) {
                hide(&window);
            }
        }
        // The window taking the focus is the person coming back to it.
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Focused(true),
            ..
        } => {
            let _ = app.emit_to(label.as_str(), WINDOW_BACK, ());
        }
        _ => {}
    })
}

/// Hides the window to the tray icon: what closing it does. Seen only by
/// apps/shell/live/close.live.ts, in the real window.
pub fn hide_window<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.hide();
}

/// Opens the window, or shows the window of the Shell already running.
/// Called by `main`.
pub fn run() {
    // Which Core this build reaches, and its window's claim (ADR 0035,
    // FLOW-CLOSE-AND-QUIT-R08). Only a development build reads ERSA_ATTACH.
    let build = startup::Build::current();
    let attach = match build {
        startup::Build::Development => std::env::var("ERSA_ATTACH").ok(),
        startup::Build::Daily => None,
    };
    let startup = startup::startup(
        build,
        attach.as_deref(),
        ersa_core::platform::default_data_dir().as_deref(),
    );
    let label = startup.attached.clone();
    let web_data = startup.web_data.clone();
    let background = std::env::var("ERSA_BACKGROUND").ok();
    let focused = !opens_unfocused(label.as_deref(), background.as_deref());
    // One Shell per user and build (FLOW-CLOSE-AND-QUIT-R02). An endpoint
    // that cannot be claimed (another user's process holds its name) costs
    // only that.
    let claimed = ersa_core::platform::labelled_endpoint(&startup.claim)
        .and_then(|endpoint| tauri::async_runtime::block_on(instance::claim(&endpoint)));
    let listener = match claimed {
        Ok(instance::Instance::Running) => return,
        Ok(instance::Instance::First(listener)) => Some(listener),
        Err(e) => {
            eprintln!("ersa: cannot make sure this is the only window: {e}");
            None
        }
    };
    let location = startup.core.location();
    let shell = Shell {
        location,
        label,
        link: Mutex::new(None),
        sink: Arc::new(std::sync::Mutex::new(None)),
        quitting: AtomicBool::new(false),
        quit_asked: AtomicU64::new(0),
        quit_heard: AtomicU64::new(0),
        launched: std::sync::Mutex::new(None),
    };
    let app = tauri::Builder::default()
        .manage(shell)
        // The system's folder dialog, which adds a project from the project
        // chip (FLOW-NEW-SESSION-R27). The capability allows only `open`.
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            core_attach,
            core_request,
            shell_show,
            shell_hide,
            shell_quit_heard,
            shell_quit,
            shell_open_link,
            shell_open_diagnostic_log
        ])
        // The window is built here rather than in tauri.conf.json so it can
        // carry the navigation guard.
        .setup(move |app| {
            let mut builder =
                WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()));
            // The daily build's web data stays in its own folder, apart from
            // a development build's (FLOW-CLOSE-AND-QUIT-R09).
            if let Some(dir) = web_data {
                builder = builder.data_directory(dir);
            }
            let window = builder
                .title("Ersa")
                .inner_size(1200.0, 800.0)
                .min_inner_size(640.0, 400.0)
                .focused(focused)
                // WebView2 activates its window as it starts, even an
                // unfocused one, unless the window cannot take focus yet.
                .focusable(focused)
                .on_navigation(guard_navigation)
                .build()?;
            if !focused {
                window.set_focusable(true)?;
            }
            build_tray(app.handle())?;
            if let Some(listener) = listener {
                let app = app.handle().clone();
                tauri::async_runtime::spawn(instance::serve_requests(listener, move || {
                    show_window(&app)
                }));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the Tauri application failed to start");
    std::process::exit(run_app(app, hide_window));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_stays_on_the_app() {
        let url = |s: &str| Url::parse(s).expect("a url");
        assert!(is_app_origin(&url("tauri://localhost/index.html")));
        assert!(is_app_origin(&url("http://tauri.localhost/index.html")));
        assert!(!is_app_origin(&url("https://example.com/")));
        assert!(!is_app_origin(&url("file:///C:/Windows/")));
        assert!(!is_app_origin(&url("http://localhost.example.com/")));
    }

    // verifies: FLOW-READ-TRANSCRIPT-R03
    #[test]
    fn opens_only_web_and_email_links() {
        for url in [
            "http://example.com/",
            "https://example.com/a?b=c",
            "mailto:someone@example.com",
            "HTTPS://EXAMPLE.COM/",
        ] {
            assert!(openable_link(url).is_some(), "{url}");
        }
        for url in [
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "ftp://example.com/",
            "irc://example.com/",
            "ms-settings:",
            "notes.md",
            "",
        ] {
            assert!(openable_link(url).is_none(), "{url}");
        }
    }

    // verifies: FLOW-READ-TRANSCRIPT-R03
    // verifies: FLOW-READ-TRANSCRIPT-R17
    // verifies: FLOW-SIGN-IN-R04
    #[test]
    fn a_link_reaches_the_system_as_given_and_as_one_piece() {
        // A web address with a query string is left exactly as it was given.
        let sign_in = "https://example.com/oauth/authorize?code=true\
            &client_id=00000000-0000-4000-8000-000000000000\
            &redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback\
            &scope=org%3Acreate_api_key+user%3Aprofile&state=a,b,c";
        for address in [sign_in, "https://example.com/?a=1&b=2,3"] {
            assert_eq!(
                openable_link(address).map(String::from).as_deref(),
                Some(address)
            );
        }
        // An email address's quote and space would start an argument of its
        // own on the mail app's command line, so they arrive escaped.
        assert_eq!(
            openable_link("mailto:a\" -x b@example.com?subject=Hi there")
                .map(String::from)
                .as_deref(),
            Some("mailto:a%22%20-x%20b@example.com?subject=Hi%20there")
        );
    }

    // verifies: FLOW-SIGN-IN-R04
    // verifies: FLOW-READ-TRANSCRIPT-R03
    #[test]
    fn a_chosen_link_reaches_the_system_opener_whole() {
        // The sign-in page and a link in the agent's words both arrive here.
        let address = "https://example.com/oauth/authorize?code=true&client_id=link-test\
            &redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback&scope=a+b&state=a,b,c";
        assert_eq!(shell_open_link(address.to_string()), Ok(()));
        assert!(opener::fake_system::was_opened(std::ffi::OsStr::new(
            address
        )));
        // A web page the window would have shown opens in the browser too.
        let page = "https://example.com/navigation-test?a=1&b=2,3";
        assert!(!guard_navigation(&Url::parse(page).expect("a url")));
        assert!(opener::fake_system::was_opened(std::ffi::OsStr::new(page)));
        // Nothing of any other scheme reaches it.
        assert!(shell_open_link("file:///C:/Windows/notepad.exe".to_string()).is_err());
    }

    // verifies: FLOW-READ-RAW-LOG-R13
    #[test]
    fn the_diagnostic_log_reaches_the_system_opener() {
        let dir = tempfile::tempdir().expect("a folder");
        let log = dir.path().join("core.log");
        std::fs::write(&log, "WARN something\n").expect("a log");
        assert_eq!(open_diagnostic_log(&log), Ok(()));
        assert!(opener::fake_system::was_opened(log.as_os_str()));

        // When the system cannot open it, the person is told why.
        let refused = dir
            .path()
            .join(format!("{}.log", opener::fake_system::UNOPENABLE));
        std::fs::write(&refused, "").expect("a log");
        assert_eq!(
            open_diagnostic_log(&refused),
            Err(format!(
                "{}: {}",
                refused.display(),
                opener::fake_system::refusal()
            ))
        );
    }

    #[test]
    fn only_an_attached_window_opens_in_the_background() {
        assert!(opens_unfocused(Some("live-1"), Some("1")));
        // The user's own window, and every release build, has no label.
        assert!(!opens_unfocused(None, Some("1")));
        assert!(!opens_unfocused(Some("live-1"), None));
        assert!(!opens_unfocused(Some("live-1"), Some("0")));
    }
}
