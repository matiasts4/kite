//! Cross-platform local IPC transport for `kite-ctxd`.
//!
//! - Windows: Named Pipe (`\\.\pipe\kite-ctxd-<8hex_user_hash>`) with a
//!   current-user-only DACL and `PIPE_REJECT_REMOTE_CLIENTS`.
//! - Unix: Unix Domain Socket (`$XDG_RUNTIME_DIR/kite-ctxd.sock` or
//!   `~/.kite/ctx/ctxd.sock`) with `0600` file permissions.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};

/// Bidirectional byte stream returned by [`DaemonListener::accept`] and [`connect`].
pub trait ReadWriteStream: Read + Write + Send {}

impl<T: Read + Write + Send> ReadWriteStream for T {}

static TEST_ENDPOINT_SEQ: AtomicU64 = AtomicU64::new(1);

/// Endpoint path resolution helpers for `kite-ctxd`.
pub struct DaemonEndpoint;

impl DaemonEndpoint {
    /// Default current-user isolated endpoint path for the active platform.
    pub fn default_endpoint() -> String {
        #[cfg(windows)]
        {
            let user = std::env::var("USERNAME").unwrap_or_default();
            let profile = std::env::var("USERPROFILE").unwrap_or_default();
            let mut hasher = blake3::Hasher::new();
            hasher.update(user.to_ascii_lowercase().as_bytes());
            hasher.update(b"|");
            hasher.update(profile.to_ascii_lowercase().as_bytes());
            let hash = hasher.finalize().to_hex();
            format!(r"\\.\pipe\kite-ctxd-{}", &hash.as_str()[..8])
        }
        #[cfg(unix)]
        {
            if let Ok(runtime_dir) = std::env::var("XDG_RUNTIME_DIR") {
                let p = std::path::PathBuf::from(runtime_dir.trim());
                if !runtime_dir.trim().is_empty() && p.is_dir() {
                    return p.join("kite-ctxd.sock").to_string_lossy().into_owned();
                }
            }
            let base = crate::hooks::resolve_home_dir()
                .join(".kite")
                .join("ctx");
            base.join("ctxd.sock").to_string_lossy().into_owned()
        }
    }

    /// Generate an isolated endpoint unique to this process and call for tests.
    pub fn test_endpoint(tag: &str) -> String {
        let seq = TEST_ENDPOINT_SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let clean: String = tag
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(24)
            .collect();
        #[cfg(windows)]
        {
            format!(r"\\.\pipe\kite-ctxd-test-{pid}-{seq}-{clean}")
        }
        #[cfg(unix)]
        {
            std::env::temp_dir()
                .join(format!("kite-ctxd-test-{pid}-{seq}-{clean}.sock"))
                .to_string_lossy()
                .into_owned()
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::ffi::OsStr;
    use std::io::{self, Read, Write};
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use parking_lot::Mutex;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_BROKEN_PIPE, ERROR_FILE_NOT_FOUND,
        ERROR_NO_DATA, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED,
        GENERIC_ALL, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Security::{
        AddAccessAllowedAce, GetLengthSid, GetTokenInformation, InitializeAcl,
        InitializeSecurityDescriptor, SetSecurityDescriptorDacl, TokenUser, ACL,
        SECURITY_ATTRIBUTES, SECURITY_DESCRIPTOR, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FlushFileBuffers, ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PeekNamedPipe, WaitNamedPipeW,
        PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES,
        PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    use super::ReadWriteStream;
    use crate::error::{CtxError, Result};

    const PIPE_BUF_BYTES: u32 = 64 * 1024;
    const ACL_REVISION_NUM: u32 = 2;
    const SECURITY_DESCRIPTOR_REVISION_NUM: u32 = 1;

    fn to_wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    /// Owns the backing buffers for a current-user-only `SECURITY_DESCRIPTOR` DACL.
    struct CurrentUserSecurity {
        sd_buf: Vec<u64>,
        _acl_buf: Vec<u64>,
    }

    impl CurrentUserSecurity {
        fn build() -> Result<Self> {
            unsafe {
                let mut token: HANDLE = ptr::null_mut();
                if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                    return Err(CtxError::Io(io::Error::last_os_error()));
                }

                let mut required: u32 = 0;
                GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut required);
                if required == 0 {
                    let err = io::Error::last_os_error();
                    CloseHandle(token);
                    return Err(CtxError::Io(err));
                }

                let mut user_buf = vec![0u64; (required as usize + 7) / 8];
                let ok = GetTokenInformation(
                    token,
                    TokenUser,
                    user_buf.as_mut_ptr().cast(),
                    required,
                    &mut required,
                );
                CloseHandle(token);
                if ok == 0 {
                    return Err(CtxError::Io(io::Error::last_os_error()));
                }

                let token_user = &*(user_buf.as_ptr().cast::<TOKEN_USER>());
                let sid = token_user.User.Sid;
                let sid_len = GetLengthSid(sid);
                if sid_len == 0 {
                    return Err(CtxError::Io(io::Error::last_os_error()));
                }

                // ACCESS_ALLOWED_ACE header is 8 bytes (AceType/Flags/Size + ACCESS_MASK).
                let acl_size = (std::mem::size_of::<ACL>() + 8 + sid_len as usize + 7) & !7;
                let mut acl_buf = vec![0u64; (acl_size + 7) / 8];
                let acl_ptr = acl_buf.as_mut_ptr().cast::<ACL>();
                if InitializeAcl(acl_ptr, acl_size as u32, ACL_REVISION_NUM) == 0 {
                    return Err(CtxError::Io(io::Error::last_os_error()));
                }
                if AddAccessAllowedAce(acl_ptr, ACL_REVISION_NUM, GENERIC_ALL, sid) == 0 {
                    return Err(CtxError::Io(io::Error::last_os_error()));
                }

                let sd_words = (std::mem::size_of::<SECURITY_DESCRIPTOR>() + 7) / 8;
                let mut sd_buf = vec![0u64; sd_words.max(8)];
                let sd_ptr = sd_buf.as_mut_ptr().cast::<SECURITY_DESCRIPTOR>();
                if InitializeSecurityDescriptor(sd_ptr.cast(), SECURITY_DESCRIPTOR_REVISION_NUM)
                    == 0
                {
                    return Err(CtxError::Io(io::Error::last_os_error()));
                }
                if SetSecurityDescriptorDacl(sd_ptr.cast(), 1, acl_ptr, 0) == 0 {
                    return Err(CtxError::Io(io::Error::last_os_error()));
                }

                Ok(Self {
                    sd_buf,
                    _acl_buf: acl_buf,
                })
            }
        }

        fn as_attributes(&mut self) -> SECURITY_ATTRIBUTES {
            SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: self.sd_buf.as_mut_ptr().cast(),
                bInheritHandle: 0,
            }
        }
    }

    fn create_pipe_instance(wide_name: &[u16], first_instance: bool) -> Result<HANDLE> {
        let mut security = CurrentUserSecurity::build()?;
        let mut sa = security.as_attributes();
        let mut open_mode = PIPE_ACCESS_DUPLEX;
        if first_instance {
            open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
        }
        let pipe_mode =
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;
        let handle = unsafe {
            CreateNamedPipeW(
                wide_name.as_ptr(),
                open_mode,
                pipe_mode,
                PIPE_UNLIMITED_INSTANCES,
                PIPE_BUF_BYTES,
                PIPE_BUF_BYTES,
                0,
                &mut sa,
            )
        };
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return Err(CtxError::Io(io::Error::last_os_error()));
        }
        Ok(handle)
    }

    struct RawPipeHandle(HANDLE);
    unsafe impl Send for RawPipeHandle {}

    pub struct PipeStream {
        handle: HANDLE,
        server_side: bool,
        read_timeout: Duration,
        running: Option<Arc<AtomicBool>>,
    }

    unsafe impl Send for PipeStream {}

    impl PipeStream {
        fn new(
            handle: HANDLE,
            server_side: bool,
            read_timeout: Duration,
            running: Option<Arc<AtomicBool>>,
        ) -> Self {
            Self {
                handle,
                server_side,
                read_timeout,
                running,
            }
        }
    }

    impl Read for PipeStream {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            let deadline = Instant::now() + self.read_timeout;
            loop {
                if let Some(ref run) = self.running {
                    if !run.load(Ordering::Acquire) {
                        return Ok(0);
                    }
                }
                let mut avail: u32 = 0;
                let peek_ok = unsafe {
                    PeekNamedPipe(
                        self.handle,
                        ptr::null_mut(),
                        0,
                        ptr::null_mut(),
                        &mut avail,
                        ptr::null_mut(),
                    )
                };
                if peek_ok == 0 {
                    let code = unsafe { GetLastError() };
                    if code == ERROR_BROKEN_PIPE
                        || code == ERROR_NO_DATA
                        || code == ERROR_PIPE_NOT_CONNECTED
                    {
                        return Ok(0);
                    }
                    return Err(io::Error::from_raw_os_error(code as i32));
                }
                if avail > 0 {
                    break;
                }
                if Instant::now() >= deadline {
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "named pipe read timed out",
                    ));
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            let to_read = buf.len().min(u32::MAX as usize) as u32;
            let mut bytes_read: u32 = 0;
            let ok = unsafe {
                ReadFile(
                    self.handle,
                    buf.as_mut_ptr().cast(),
                    to_read,
                    &mut bytes_read,
                    ptr::null_mut(),
                )
            };
            if ok != 0 {
                return Ok(bytes_read as usize);
            }
            let code = unsafe { GetLastError() };
            if code == ERROR_BROKEN_PIPE || code == ERROR_NO_DATA || code == ERROR_PIPE_NOT_CONNECTED {
                return Ok(0);
            }
            Err(io::Error::from_raw_os_error(code as i32))
        }
    }

    impl Write for PipeStream {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            let to_write = buf.len().min(u32::MAX as usize) as u32;
            let mut bytes_written: u32 = 0;
            let ok = unsafe {
                WriteFile(
                    self.handle,
                    buf.as_ptr().cast(),
                    to_write,
                    &mut bytes_written,
                    ptr::null_mut(),
                )
            };
            if ok != 0 {
                return Ok(bytes_written as usize);
            }
            Err(io::Error::last_os_error())
        }

        fn flush(&mut self) -> io::Result<()> {
            if self.server_side && !self.handle.is_null() && self.handle != INVALID_HANDLE_VALUE {
                unsafe {
                    let _ = FlushFileBuffers(self.handle);
                }
            }
            Ok(())
        }
    }

    impl Drop for PipeStream {
        fn drop(&mut self) {
            if !self.handle.is_null() && self.handle != INVALID_HANDLE_VALUE {
                unsafe {
                    if self.server_side {
                        let _ = FlushFileBuffers(self.handle);
                        DisconnectNamedPipe(self.handle);
                    }
                    CloseHandle(self.handle);
                }
            }
        }
    }

    pub struct DaemonListener {
        endpoint: String,
        wide_name: Vec<u16>,
        pending: Mutex<Option<RawPipeHandle>>,
    }

    impl DaemonListener {
        pub fn bind(endpoint: &str) -> Result<Self> {
            let wide_name = to_wide_null(endpoint);
            let first = create_pipe_instance(&wide_name, true)?;
            Ok(Self {
                endpoint: endpoint.to_string(),
                wide_name,
                pending: Mutex::new(Some(RawPipeHandle(first))),
            })
        }

        pub fn endpoint(&self) -> &str {
            &self.endpoint
        }

        pub fn accept(
            &self,
            running: &Arc<AtomicBool>,
        ) -> Result<Option<Box<dyn ReadWriteStream>>> {
            loop {
                if !running.load(Ordering::Acquire) {
                    return Ok(None);
                }

                let pipe = match self.pending.lock().take() {
                    Some(raw) => raw.0,
                    None => create_pipe_instance(&self.wide_name, false)?,
                };

                let connected = unsafe { ConnectNamedPipe(pipe, ptr::null_mut()) };
                let ok = connected != 0 || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
                if !ok {
                    let err = io::Error::last_os_error();
                    unsafe {
                        CloseHandle(pipe);
                    }
                    if !running.load(Ordering::Acquire) {
                        return Ok(None);
                    }
                    return Err(CtxError::Io(err));
                }

                if !running.load(Ordering::Acquire) {
                    unsafe {
                        DisconnectNamedPipe(pipe);
                        CloseHandle(pipe);
                    }
                    return Ok(None);
                }

                // Immediately queue the next listening instance to avoid ERROR_FILE_NOT_FOUND gaps.
                if let Ok(next) = create_pipe_instance(&self.wide_name, false) {
                    *self.pending.lock() = Some(RawPipeHandle(next));
                }

                return Ok(Some(Box::new(PipeStream::new(
                    pipe,
                    true,
                    Duration::from_secs(30),
                    Some(Arc::clone(running)),
                ))));
            }
        }

        pub fn wake_accept(&self) {
            let handle = unsafe {
                CreateFileW(
                    self.wide_name.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    ptr::null(),
                    OPEN_EXISTING,
                    0,
                    ptr::null_mut(),
                )
            };
            if handle != INVALID_HANDLE_VALUE && !handle.is_null() {
                unsafe {
                    CloseHandle(handle);
                }
            }
        }
    }

    impl Drop for DaemonListener {
        fn drop(&mut self) {
            if let Some(raw) = self.pending.lock().take() {
                if !raw.0.is_null() && raw.0 != INVALID_HANDLE_VALUE {
                    unsafe {
                        CloseHandle(raw.0);
                    }
                }
            }
        }
    }

    pub fn connect(endpoint: &str, timeout: Duration) -> Result<Box<dyn ReadWriteStream>> {
        connect_inner(endpoint, timeout, true)
    }

    /// Connect without sleeping on `ERROR_FILE_NOT_FOUND` (returns immediately if no server is listening).
    pub fn connect_fast(endpoint: &str, timeout: Duration) -> Result<Box<dyn ReadWriteStream>> {
        connect_inner(endpoint, timeout, false)
    }

    fn connect_inner(
        endpoint: &str,
        timeout: Duration,
        retry_not_found: bool,
    ) -> Result<Box<dyn ReadWriteStream>> {
        let wide_name = to_wide_null(endpoint);
        let deadline = Instant::now() + timeout;

        loop {
            let handle = unsafe {
                CreateFileW(
                    wide_name.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    ptr::null(),
                    OPEN_EXISTING,
                    0,
                    ptr::null_mut(),
                )
            };
            if handle != INVALID_HANDLE_VALUE && !handle.is_null() {
                return Ok(Box::new(PipeStream::new(
                    handle,
                    false,
                    timeout.max(Duration::from_secs(1)),
                    None,
                )));
            }

            let code = unsafe { GetLastError() };
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(CtxError::Io(io::Error::from_raw_os_error(code as i32)));
            }

            match code {
                ERROR_PIPE_BUSY => {
                    let wait_ms = remaining.as_millis().clamp(1, u32::MAX as u128) as u32;
                    unsafe {
                        WaitNamedPipeW(wide_name.as_ptr(), wait_ms);
                    }
                }
                ERROR_FILE_NOT_FOUND | ERROR_ACCESS_DENIED if retry_not_found => {
                    std::thread::sleep(Duration::from_millis(5).min(remaining));
                }
                _ => {
                    return Err(CtxError::Io(io::Error::from_raw_os_error(code as i32)));
                }
            }
        }
    }
}

#[cfg(unix)]
mod platform {
    use std::fs;
    use std::io;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use super::ReadWriteStream;
    use crate::error::{CtxError, Result};

    pub struct DaemonListener {
        endpoint: String,
        path: PathBuf,
        listener: UnixListener,
    }

    impl DaemonListener {
        pub fn bind(endpoint: &str) -> Result<Self> {
            let path = PathBuf::from(endpoint);
            if let Some(parent) = path.parent() {
                if !parent.as_os_str().is_empty() && !parent.exists() {
                    fs::create_dir_all(parent)?;
                    let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
                }
            }
            if path.exists() {
                let _ = fs::remove_file(&path);
            }
            let listener = UnixListener::bind(&path)?;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
            listener.set_nonblocking(true)?;
            Ok(Self {
                endpoint: endpoint.to_string(),
                path,
                listener,
            })
        }

        pub fn endpoint(&self) -> &str {
            &self.endpoint
        }

        pub fn accept(
            &self,
            running: &Arc<AtomicBool>,
        ) -> Result<Option<Box<dyn ReadWriteStream>>> {
            loop {
                if !running.load(Ordering::Acquire) {
                    return Ok(None);
                }
                match self.listener.accept() {
                    Ok((stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
                        return Ok(Some(Box::new(stream)));
                    }
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    Err(err) => return Err(CtxError::Io(err)),
                }
            }
        }

        pub fn wake_accept(&self) {
            let _ = UnixStream::connect(&self.path);
        }
    }

    impl Drop for DaemonListener {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.path);
        }
    }

    pub fn connect(endpoint: &str, timeout: Duration) -> Result<Box<dyn ReadWriteStream>> {
        let deadline = Instant::now() + timeout;
        loop {
            match UnixStream::connect(endpoint) {
                Ok(stream) => {
                    let _ = stream.set_read_timeout(Some(timeout));
                    let _ = stream.set_write_timeout(Some(timeout));
                    return Ok(Box::new(stream));
                }
                Err(err) => {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        return Err(CtxError::Io(err));
                    }
                    std::thread::sleep(Duration::from_millis(5).min(remaining));
                }
            }
        }
    }

    pub fn connect_fast(endpoint: &str, timeout: Duration) -> Result<Box<dyn ReadWriteStream>> {
        let stream = UnixStream::connect(endpoint)?;
        let _ = stream.set_read_timeout(Some(timeout));
        let _ = stream.set_write_timeout(Some(timeout));
        Ok(Box::new(stream))
    }
}

pub use platform::{connect, connect_fast, DaemonListener};
