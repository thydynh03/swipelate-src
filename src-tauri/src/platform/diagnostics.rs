//! Content-free diagnostics. Kept under platform because HRESULT is Windows-only.
use std::error::Error;

/// Never format an error, its URL, body, or context. Only typed metadata is safe.
pub(crate) fn safe_error(mut error: &(dyn Error + 'static)) -> String {
    // Bound traversal even for a third-party error with a cyclic source chain.
    for _ in 0..16 {
        if let Some(error) = error.downcast_ref::<reqwest::Error>() {
            return if error.is_timeout() {
                "reqwest timeout".into()
            } else if error.is_connect() {
                "reqwest connect".into()
            } else if let Some(status) = error.status() {
                format!("reqwest status {}", status.as_u16())
            } else if error.is_decode() {
                "reqwest decode".into()
            } else {
                "reqwest other".into()
            };
        }
        if let Some(error) = error.downcast_ref::<std::io::Error>() {
            return format!("io {:?} os={:?}", error.kind(), error.raw_os_error());
        }
        #[cfg(windows)]
        if let Some(error) = error.downcast_ref::<windows::core::Error>() {
            return format!("windows HRESULT=0x{:08X}", error.code().0 as u32);
        }
        match error.source() {
            Some(source) => error = source,
            None => break,
        }
    }
    "other".into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::Duration;

    const PRIVATE: &str = "user-selected-text-api-key";

    fn response(status: u16) -> reqwest::Response {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/?q={PRIVATE}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut buffer = [0; 4096];
            socket.read(&mut buffer).unwrap();
            write!(socket, "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{PRIVATE}", PRIVATE.len()).unwrap();
        });
        let response = tauri::async_runtime::block_on(async {
            reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(5))
                .build().unwrap().get(url).send().await.unwrap()
        });
        server.join().unwrap();
        response
    }

    #[test]
    fn status_and_decode_omit_url_body_and_anyhow_context() {
        let error = response(429).error_for_status().unwrap_err();
        assert!(error.url().unwrap().as_str().contains(PRIVATE));
        let error = anyhow::Error::new(error).context(format!("https://private.test/{PRIVATE}"));
        assert_eq!(safe_error(error.as_ref()), "reqwest status 429");
        let error = tauri::async_runtime::block_on(response(200).json::<serde_json::Value>()).unwrap_err();
        assert_eq!(safe_error(&error), "reqwest decode");
        assert!(!safe_error(&error).contains(PRIVATE));
    }

    #[test]
    fn connect_and_timeout_omit_sensitive_url() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/?q={PRIVATE}", listener.local_addr().unwrap());
        let client = reqwest::Client::builder().no_proxy().timeout(Duration::from_millis(100)).build().unwrap();
        let error = tauri::async_runtime::block_on(async { client.get(&url).send().await }).unwrap_err();
        assert!(error.url().unwrap().as_str().contains(PRIVATE));
        assert_eq!(safe_error(&error), "reqwest timeout");
        drop(listener);
        // Windows can take longer than 100 ms to report connection refusal.
        let error = tauri::async_runtime::block_on(async {
            client.get(&url).timeout(Duration::from_secs(5)).send().await
        }).unwrap_err();
        assert!(error.url().unwrap().as_str().contains(PRIVATE));
        assert_eq!(safe_error(&error), "reqwest connect");
    }

    #[test]
    fn io_preserves_kind_and_os_code_without_custom_message() {
        let error = std::io::Error::new(std::io::ErrorKind::PermissionDenied, format!("https://private.test/{PRIVATE}"));
        assert_eq!(safe_error(&error), "io PermissionDenied os=None");
        let error = std::io::Error::from_raw_os_error(5);
        let expected = format!("io {:?} os=Some(5)", error.kind());
        let error = anyhow::Error::new(error).context(PRIVATE);
        assert_eq!(safe_error(error.as_ref()), expected);
    }

    #[test]
    fn unknown_error_is_never_formatted() {
        #[derive(Debug)]
        struct Unprintable;
        impl std::fmt::Display for Unprintable {
            fn fmt(&self, _: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                panic!("error Display must never be called");
            }
        }
        impl Error for Unprintable {}
        assert_eq!(safe_error(&Unprintable), "other");
        let error = anyhow::anyhow!("https://private.test/{PRIVATE}");
        assert_eq!(safe_error(error.as_ref()), "other");
    }

    #[cfg(windows)]
    #[test]
    fn windows_preserves_hresult_without_message() {
        let error = windows::core::Error::new(windows::core::HRESULT(0x80070005u32 as i32), PRIVATE);
        let error = anyhow::Error::new(error).context(PRIVATE);
        assert_eq!(safe_error(error.as_ref()), "windows HRESULT=0x80070005");
    }
}
