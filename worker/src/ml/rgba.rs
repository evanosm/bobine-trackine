//! Images en couleur écrites par Bobine (`media.frames`, format `rgba`) : les modèles d'IA voient
//! la couleur, le moteur classique le gris (`frames.rs`). Mêmes règles : chemin relatif au
//! dossier de travail (HOSTILE, vérifié par `work_file`), tailles bornées, lecture image par image.

use crate::frames::{Failure, work_file};
use serde::Deserialize;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

const MAX_SIDE: usize = 4096;
const MAX_FRAMES: usize = 20_000;
const MAX_HEADER_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Deserialize)]
struct Header {
    raw: String,
    count: usize,
    width: usize,
    height: usize,
    format: String,
    #[serde(default)]
    timestamps: Vec<f64>,
}

/// Lot d'images RGBA, lues une par une.
pub struct RgbaFrames {
    pub width: usize,
    pub height: usize,
    pub count: usize,
    pub timestamps: Vec<f64>,
    reader: BufReader<File>,
    read: usize,
}

impl RgbaFrames {
    pub fn open(work_dir: &Path, header: &str) -> Result<RgbaFrames, Failure> {
        let io = |e: std::io::Error| Failure::new("io", e.to_string());
        let header_path = work_file(work_dir, header)?;
        if std::fs::metadata(&header_path).map_err(io)?.len() > MAX_HEADER_BYTES {
            return Err(Failure::new("bad_header", "header file is too big"));
        }
        let text = std::fs::read_to_string(&header_path).map_err(io)?;
        let h: Header =
            serde_json::from_str(&text).map_err(|e| Failure::new("bad_header", e.to_string()))?;
        if h.format != "rgba" {
            return Err(Failure::new(
                "bad_format",
                "frames must be in the rgba format",
            ));
        }
        if h.count == 0 || h.count > MAX_FRAMES {
            return Err(Failure::new("bad_header", "no frames, or too many"));
        }
        if !(16..=MAX_SIDE).contains(&h.width) || !(16..=MAX_SIDE).contains(&h.height) {
            return Err(Failure::new("bad_header", "frame size out of range"));
        }
        let raw_path = work_file(work_dir, &h.raw)?;
        let per_frame = (h.width * h.height * 4) as u64;
        if std::fs::metadata(&raw_path).map_err(io)?.len() < per_frame * h.count as u64 {
            return Err(Failure::new(
                "bad_header",
                "raw file is shorter than announced",
            ));
        }
        let mut timestamps = h.timestamps;
        if timestamps.len() != h.count || timestamps.iter().any(|t| !t.is_finite()) {
            timestamps = (0..h.count).map(|i| i as f64).collect();
        }
        Ok(RgbaFrames {
            width: h.width,
            height: h.height,
            count: h.count,
            timestamps,
            reader: BufReader::new(File::open(raw_path).map_err(io)?),
            read: 0,
        })
    }

    /// Image suivante (octets RGBA), ou `None` après la dernière.
    pub fn next_frame(&mut self) -> Result<Option<Vec<u8>>, Failure> {
        if self.read >= self.count {
            return Ok(None);
        }
        let mut data = vec![0u8; self.width * self.height * 4];
        self.reader
            .read_exact(&mut data)
            .map_err(|e| Failure::new("io", e.to_string()))?;
        self.read += 1;
        Ok(Some(data))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gray_frames_are_refused() {
        let dir = std::env::temp_dir().join(format!("trackine-rgba-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dossier");
        std::fs::write(dir.join("f.raw"), vec![0u8; 16 * 16]).expect("raw");
        std::fs::write(
            dir.join("f.json"),
            r#"{"raw":"f.raw","count":1,"width":16,"height":16,"format":"gray"}"#,
        )
        .expect("en-tête");
        let failure = RgbaFrames::open(&dir, "f.json").err().map(|f| f.code);
        assert_eq!(failure, Some("bad_format"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn frames_are_read_one_after_the_other() {
        let dir = std::env::temp_dir().join(format!("trackine-rgba2-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dossier");
        let mut raw = vec![1u8; 16 * 16 * 4];
        raw.extend(vec![2u8; 16 * 16 * 4]);
        std::fs::write(dir.join("f.raw"), raw).expect("raw");
        std::fs::write(
            dir.join("f.json"),
            r#"{"raw":"f.raw","count":2,"width":16,"height":16,"format":"rgba","timestamps":[0.5,1.0]}"#,
        )
        .expect("en-tête");
        let mut set = RgbaFrames::open(&dir, "f.json").expect("lot");
        assert_eq!(set.timestamps, vec![0.5, 1.0]);
        assert_eq!(set.next_frame().expect("1").map(|f| f[0]), Some(1));
        assert_eq!(set.next_frame().expect("2").map(|f| f[0]), Some(2));
        assert!(set.next_frame().expect("fin").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
