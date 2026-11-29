//! Données de suivi gardées par Trackine (`track_save`, `track_load`) : un fichier JSON par clé
//! dans `tracks/` du dossier de données. La clé vient du plugin (id du clip et empreinte du
//! média) : elle n'entre jamais dans un chemin telle quelle, seulement son empreinte FNV-1a.
//! Le contenu est celui du plugin (format versionné, champ `version`), plafonné en taille.
//!
//! Dossier de données : `BOBINE_DATA_DIR` (Bobine 0.6.6), gardé entre les sessions et les mises à
//! jour, plafonné à 1 Go par Bobine (les plus anciens fichiers partent au-delà). Sans lui (Bobine
//! plus ancienne), le dossier de travail, que Bobine vide à chaque session.

use crate::frames::Failure;
use serde_json::Value;
use std::path::{Path, PathBuf};

/// Taille maximale d'un suivi gardé (4 points sur 20 000 images tiennent largement).
const MAX_BYTES: usize = 8 * 1024 * 1024;
const FOLDER: &str = "tracks";
pub const DATA_ENV: &str = "BOBINE_DATA_DIR";

/// Dossier des données durables : celui de Bobine s'il est donné, sinon le dossier de travail.
pub fn data_dir(work_dir: &Path) -> PathBuf {
    match std::env::var_os(DATA_ENV) {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        _ => work_dir.to_path_buf(),
    }
}

/// Empreinte FNV-1a 64 bits d'une clé, en hexadécimal : un nom de fichier sûr.
pub(crate) fn file_name(key: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}.json")
}

fn path_of(work_dir: &Path, key: &str) -> PathBuf {
    data_dir(work_dir).join(FOLDER).join(file_name(key))
}

fn check_key(key: &str) -> Result<(), Failure> {
    if key.is_empty() || key.len() > 2048 {
        return Err(Failure::new("bad_params", "key must be 1 to 2048 bytes"));
    }
    Ok(())
}

/// Garde `data` (objet JSON avec un champ `version` entier) sous `key`.
pub fn save(work_dir: &Path, key: &str, data: &Value) -> Result<(), Failure> {
    check_key(key)?;
    if !data["version"].is_u64() {
        return Err(Failure::new("bad_params", "data needs an integer version"));
    }
    let text = serde_json::json!({ "key": key, "data": data }).to_string();
    if text.len() > MAX_BYTES {
        return Err(Failure::new("too_big", "tracking data is too big"));
    }
    let io = |e: std::io::Error| Failure::new("io", e.to_string());
    std::fs::create_dir_all(data_dir(work_dir).join(FOLDER)).map_err(io)?;
    // Écrit à côté puis renomme : un fichier n'est jamais lu à moitié écrit.
    let path = path_of(work_dir, key);
    let partial = path.with_extension("part");
    std::fs::write(&partial, text).map_err(io)?;
    std::fs::rename(&partial, &path).map_err(io)
}

/// Le suivi gardé sous `key`, ou `Value::Null` s'il n'y en a pas (ou s'il est illisible).
pub fn load(work_dir: &Path, key: &str) -> Result<Value, Failure> {
    check_key(key)?;
    let path = path_of(work_dir, key);
    let Ok(meta) = std::fs::metadata(&path) else {
        return Ok(Value::Null);
    };
    if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
        return Ok(Value::Null);
    }
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(Value::Null);
    };
    let Ok(stored) = serde_json::from_str::<Value>(&text) else {
        return Ok(Value::Null);
    };
    // Deux clés de même empreinte : on ne rend que la bonne.
    if stored["key"].as_str() != Some(key) {
        return Ok(Value::Null);
    }
    Ok(stored["data"].clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn work_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("trackine-store-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dossier de test");
        dir
    }

    #[test]
    fn saved_data_comes_back_under_the_same_key_only() {
        let dir = work_dir("roundtrip");
        let data = json!({ "version": 1, "points": [1, 2] });
        save(&dir, "clip-1|media:abc", &data).expect("gardé");
        assert_eq!(load(&dir, "clip-1|media:abc").expect("lu"), data);
        assert_eq!(load(&dir, "clip-2|media:abc").expect("lu"), Value::Null);
    }

    #[test]
    fn a_key_never_becomes_a_path() {
        let name = file_name("../../etc/passwd");
        assert!(name.ends_with(".json") && name.len() == 21, "{name}");
        assert!(!name.contains('/'));
        assert_eq!(name.matches('.').count(), 1);
    }

    #[test]
    fn data_without_a_version_is_refused() {
        let dir = work_dir("version");
        let error = save(&dir, "k", &json!({ "points": [] })).expect_err("refusé");
        assert_eq!(error.code, "bad_params");
    }
}
