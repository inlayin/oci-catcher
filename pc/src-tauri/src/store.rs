use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use crate::types::PersistedState;

/// On-disk JSON state: task config, profiles and settings.
pub struct Store {
    path: PathBuf,
    state: Mutex<PersistedState>,
}

impl Store {
    pub fn new(path: PathBuf) -> Result<Self, String> {
        let state = match fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str::<PersistedState>(&text)
                .map_err(|e| format!("配置文件 {} 损坏，未覆盖原文件：{e}", path.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => PersistedState::default(),
            Err(e) => return Err(format!("读取配置失败：{e}")),
        };
        Ok(Self {
            path,
            state: Mutex::new(state),
        })
    }

    pub fn snapshot(&self) -> PersistedState {
        self.state.lock().expect("store lock").clone()
    }

    pub fn update(&self, f: impl FnOnce(&mut PersistedState)) -> Result<PersistedState, String> {
        let mut guard = self.state.lock().expect("store lock");
        // Keep updates serialized through the atomic rename. Publish in memory
        // only after the file is saved, so a failed write cannot appear successful.
        let mut next = guard.clone();
        f(&mut next);
        self.persist(&next)?;
        *guard = next.clone();
        Ok(next)
    }

    fn persist(&self, state: &PersistedState) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
        }
        let text =
            serde_json::to_string_pretty(state).map_err(|e| format!("序列化配置失败：{e}"))?;
        let tmp = self.path.with_extension("json.tmp");
        fs::write(&tmp, text).map_err(|e| format!("写入配置失败：{e}"))?;
        fs::rename(&tmp, &self.path).map_err(|e| format!("保存配置失败：{e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("oci-store-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn corrupt_config_is_reported_and_preserved() {
        let dir = test_dir("corrupt");
        let path = dir.join("state.json");
        fs::write(&path, "{broken").unwrap();
        assert!(Store::new(path.clone()).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "{broken");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_save_does_not_change_memory() {
        let dir = test_dir("failed-save");
        let store = Store::new(dir.join("state.json")).unwrap();
        let before = store.snapshot().active_profile;
        fs::create_dir(dir.join("state.json.tmp")).unwrap();
        assert!(store.update(|s| s.active_profile = "unsaved".into()).is_err());
        assert_eq!(store.snapshot().active_profile, before);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn concurrent_saves_keep_memory_and_disk_consistent() {
        let dir = test_dir("concurrent");
        let path = dir.join("state.json");
        let store = std::sync::Arc::new(Store::new(path.clone()).unwrap());
        let threads: Vec<_> = (0..8).map(|i| {
            let store = store.clone();
            std::thread::spawn(move || store.update(|s| s.active_profile = format!("profile-{i}")).unwrap())
        }).collect();
        for thread in threads { thread.join().unwrap(); }
        let saved = Store::new(path).unwrap().snapshot();
        assert_eq!(saved.active_profile, store.snapshot().active_profile);
        fs::remove_dir_all(dir).unwrap();
    }
}
