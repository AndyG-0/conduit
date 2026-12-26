use keyring::Entry;

/// All of Conduit's OS-keychain entries share this "service" identifier
/// (the app's bundle id, from `tauri.conf.json`) so they group under one
/// recognizable name in Keychain Access / Credential Manager and don't
/// collide with unrelated apps' entries for the same OS account.
///
/// Native e2e builds (the test-only `e2e` feature) use their own service so a
/// test run neither sees nor touches the developer's real saved keys — the
/// keychain equivalent of `paths.rs`'s throwaway config dir.
const SERVICE: &str = if cfg!(feature = "e2e") {
    "dev.conduit.app.e2e"
} else {
    "dev.conduit.app"
};

/// Every secret Conduit stores (the global TMDB key, a per-tile Jellyfin
/// key) goes through the OS-native credential store — macOS Keychain,
/// Windows Credential Manager — rather than a file Conduit itself writes.
/// The OS handles encryption at rest and access control for it; Conduit
/// managing its own encryption instead would just relocate the problem,
/// since whatever key decrypts that file would itself need to live
/// somewhere readable by the app. Never persist a secret in `registry.json`/
/// `preferences.json` — those stay plaintext-on-disk for non-secret settings
/// only.
fn entry(account: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, account).map_err(|e| e.to_string())
}

/// The three keychain operations this module uses. `keyring::Entry` is the
/// only real implementation; the trait exists so the error-handling policy
/// below (`set_in`/`get_from`/`delete_from`) can be unit-tested against an
/// in-memory fake without touching the developer's actual OS keychain.
trait Credential {
    fn set(&self, value: &str) -> Result<(), keyring::Error>;
    fn get(&self) -> Result<String, keyring::Error>;
    fn delete(&self) -> Result<(), keyring::Error>;
}

impl Credential for Entry {
    fn set(&self, value: &str) -> Result<(), keyring::Error> {
        self.set_password(value)
    }

    fn get(&self) -> Result<String, keyring::Error> {
        self.get_password()
    }

    fn delete(&self) -> Result<(), keyring::Error> {
        self.delete_credential()
    }
}

fn set_in(credential: &impl Credential, value: &str) -> Result<(), String> {
    credential.set(value).map_err(|e| e.to_string())
}

fn get_from(credential: &impl Credential) -> Option<String> {
    credential.get().ok()
}

fn delete_from(credential: &impl Credential) -> Result<(), String> {
    match credential.delete() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

pub fn set_secret(account: &str, value: &str) -> Result<(), String> {
    set_in(&entry(account)?, value)
}

/// `None` covers both "never set" and "OS keychain unavailable/locked" —
/// same "unavailable this session, fail quietly" convention the rest of
/// this app's optional network features (TMDB/Jellyfin banners, the Aerial
/// screensaver catalog) already use for their own failure modes.
pub fn get_secret(account: &str) -> Option<String> {
    get_from(&entry(account).ok()?)
}

pub fn has_secret(account: &str) -> bool {
    get_secret(account).is_some()
}

/// A no-op, not an error, if nothing was stored for `account` — mirrors how
/// clearing an already-empty preference is treated elsewhere in this app.
pub fn delete_secret(account: &str) -> Result<(), String> {
    delete_from(&entry(account)?)
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    // Renaming this would orphan every key users have already saved.
    #[cfg(not(feature = "e2e"))]
    #[test]
    fn shipped_builds_keep_the_bundle_id_as_keychain_service() {
        assert_eq!(SERVICE, "dev.conduit.app");
    }

    #[cfg(feature = "e2e")]
    #[test]
    fn e2e_builds_use_a_separate_keychain_service() {
        assert_ne!(SERVICE, "dev.conduit.app");
    }

    /// In-memory stand-in for one keychain entry. With `locked` set, every
    /// operation fails the way a locked/denied OS keychain does.
    #[derive(Default)]
    struct FakeCredential {
        stored: RefCell<Option<String>>,
        locked: bool,
    }

    impl FakeCredential {
        fn locked() -> Self {
            Self {
                stored: RefCell::new(None),
                locked: true,
            }
        }

        fn locked_error() -> keyring::Error {
            keyring::Error::NoStorageAccess("keychain locked".into())
        }
    }

    impl Credential for FakeCredential {
        fn set(&self, value: &str) -> Result<(), keyring::Error> {
            if self.locked {
                return Err(Self::locked_error());
            }
            *self.stored.borrow_mut() = Some(value.to_string());
            Ok(())
        }

        fn get(&self) -> Result<String, keyring::Error> {
            if self.locked {
                return Err(Self::locked_error());
            }
            self.stored.borrow().clone().ok_or(keyring::Error::NoEntry)
        }

        fn delete(&self) -> Result<(), keyring::Error> {
            if self.locked {
                return Err(Self::locked_error());
            }
            self.stored
                .borrow_mut()
                .take()
                .map(|_| ())
                .ok_or(keyring::Error::NoEntry)
        }
    }

    #[test]
    fn set_then_get_round_trips() {
        let credential = FakeCredential::default();
        set_in(&credential, "tmdb-key-123").unwrap();
        assert_eq!(get_from(&credential).as_deref(), Some("tmdb-key-123"));
    }

    #[test]
    fn set_overwrites_previous_value() {
        let credential = FakeCredential::default();
        set_in(&credential, "old").unwrap();
        set_in(&credential, "new").unwrap();
        assert_eq!(get_from(&credential).as_deref(), Some("new"));
    }

    #[test]
    fn get_is_none_when_never_set() {
        assert_eq!(get_from(&FakeCredential::default()), None);
    }

    #[test]
    fn get_is_none_when_keychain_unavailable() {
        assert_eq!(get_from(&FakeCredential::locked()), None);
    }

    #[test]
    fn set_reports_keychain_errors() {
        assert!(set_in(&FakeCredential::locked(), "value").is_err());
    }

    #[test]
    fn delete_removes_stored_secret() {
        let credential = FakeCredential::default();
        set_in(&credential, "value").unwrap();
        delete_from(&credential).unwrap();
        assert_eq!(get_from(&credential), None);
    }

    #[test]
    fn delete_of_missing_secret_is_a_no_op() {
        assert_eq!(delete_from(&FakeCredential::default()), Ok(()));
    }

    #[test]
    fn delete_reports_other_keychain_errors() {
        assert!(delete_from(&FakeCredential::locked()).is_err());
    }
}
