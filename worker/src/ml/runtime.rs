//! ONNX Runtime, chargé au premier usage, et les fichiers des modèles.
//!
//! Rien de tout cela n'est dans le paquet du plugin (plafond de 50 Mo) : bibliothèque d'ONNX
//! Runtime et poids sont des RESSOURCES téléchargées une fois, sommes vérifiées, gardées entre les
//! sessions de Bobine (docs/ia.md, « Téléchargement des poids »). Le programme natif les lit dans
//! le dossier que Bobine lui donne, `BOBINE_RESOURCES_DIR` (API à ajouter à Bobine) ; à défaut,
//! en développement, dans `resources/` du dossier de travail.
//!
//! Disposition du dossier :
//! - `onnxruntime/libonnxruntime.dylib` (macOS), `onnxruntime/libonnxruntime.so` (Linux),
//!   `onnxruntime/onnxruntime.dll` (Windows) ;
//! - `edgetam/edgetam_{encoder,mem_attn,decoder,mem_enc}.onnx` et `edgetam/edgetam.json`.

use crate::frames::Failure;
use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Variable d'environnement du dossier des ressources (API proposée à Bobine).
pub const RESOURCES_ENV: &str = "BOBINE_RESOURCES_DIR";

/// Nom de la bibliothèque d'ONNX Runtime sur cette plateforme.
pub const RUNTIME_FILE: &str = if cfg!(target_os = "windows") {
    "onnxruntime.dll"
} else if cfg!(target_os = "macos") {
    "libonnxruntime.dylib"
} else {
    "libonnxruntime.so"
};

/// Dossier des ressources : celui de Bobine s'il est donné, sinon `resources/` du dossier de travail.
pub fn resources_dir(work_dir: &Path) -> PathBuf {
    match std::env::var_os(RESOURCES_ENV) {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        _ => work_dir.join("resources"),
    }
}

pub fn runtime_path(resources: &Path) -> PathBuf {
    resources.join("onnxruntime").join(RUNTIME_FILE)
}

/// Une ressource manquante : le plugin propose de la télécharger (le message ne cite aucun chemin).
pub fn missing(what: &str) -> Failure {
    Failure::new("ml_missing", what)
}

/// ONNX Runtime chargé (un par processus : ONNX Runtime n'accepte qu'un environnement).
pub struct Runtime {
    env: Environment,
}

/// Le Runtime du processus, chargé au premier appel qui réussit.
static SHARED: OnceLock<Runtime> = OnceLock::new();

impl Runtime {
    /// Le Runtime du processus : ONNX Runtime n'accepte qu'un environnement par processus, il est
    /// donc chargé une fois et gardé jusqu'à l'arrêt du programme.
    pub fn shared(resources: &Path) -> Result<&'static Runtime, Failure> {
        if let Some(runtime) = SHARED.get() {
            return Ok(runtime);
        }
        let runtime = Runtime::load(resources)?;
        // Un seul fil appelle : `get_or_init` rend celui qu'on vient de charger.
        Ok(SHARED.get_or_init(|| runtime))
    }

    /// Charge la bibliothèque (une fois par processus, voir `shared`).
    fn load(resources: &Path) -> Result<Runtime, Failure> {
        let lib = runtime_path(resources);
        if !lib.is_file() {
            return Err(missing("onnxruntime"));
        }
        let builder = ort::init_from(&lib)
            .map_err(|e| Failure::new("ml_runtime", format!("ONNX Runtime: {e}")))?;
        let env = builder
            .with_name("trackine")
            .build()
            .map_err(|e| Failure::new("ml_runtime", format!("ONNX Runtime: {e}")))?;
        Ok(Runtime { env })
    }

    /// Ouvre un graphe ONNX (processeur, tous les cœurs).
    pub fn session(&self, path: &Path) -> Result<Session, Failure> {
        let fail = |e: String| Failure::new("ml_model", e);
        let mut builder = Session::builder(&self.env).map_err(|e| fail(e.to_string()))?;
        builder
            .commit_from_file(path)
            .map_err(|e| fail(format!("{}: {e}", file_label(path))))
    }
}

/// Nom de fichier seul, pour un message d'erreur sans chemin.
fn file_label(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Une entrée d'un graphe : forme et valeurs.
pub enum Input {
    F32(Vec<i64>, Vec<f32>),
    I32(Vec<i64>, Vec<i32>),
}

/// Une sortie : forme et valeurs.
#[derive(Debug, Clone)]
pub struct Output {
    pub shape: Vec<i64>,
    pub data: Vec<f32>,
}

/// Exécute `session` avec des entrées nommées ; rend les sorties f32 par nom.
pub fn run(
    session: &mut Session,
    inputs: Vec<(&str, Input)>,
) -> Result<HashMap<String, Output>, Failure> {
    let fail = |e: ort::Error| Failure::new("ml_inference", e.to_string());
    let mut values = Vec::with_capacity(inputs.len());
    for (name, input) in inputs {
        let value: ort::session::SessionInputValue = match input {
            Input::F32(shape, data) => Tensor::from_array((shape, data)).map_err(fail)?.into(),
            Input::I32(shape, data) => Tensor::from_array((shape, data)).map_err(fail)?.into(),
        };
        values.push((std::borrow::Cow::Borrowed(name), value));
    }
    let outputs = session.run(values).map_err(fail)?;
    let mut out = HashMap::new();
    for (name, value) in outputs.iter() {
        let (shape, data) = value.try_extract_tensor::<f32>().map_err(fail)?;
        out.insert(
            name.to_string(),
            Output {
                shape: shape.to_vec(),
                data: data.to_vec(),
            },
        );
    }
    Ok(out)
}

/// La sortie `name`, ou une erreur claire si le graphe ne la rend pas.
pub fn take(outputs: &mut HashMap<String, Output>, name: &str) -> Result<Output, Failure> {
    outputs
        .remove(name)
        .ok_or_else(|| Failure::new("ml_model", format!("missing output {name}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_work_folder_holds_the_resources_when_bobine_gives_none() {
        // Le test ne pose pas la variable : sous `cargo test`, elle n'existe pas.
        if std::env::var_os(RESOURCES_ENV).is_none() {
            assert_eq!(
                resources_dir(Path::new("/work")),
                PathBuf::from("/work/resources")
            );
        }
    }

    #[test]
    fn a_missing_runtime_is_reported_without_a_path() {
        let Err(failure) = Runtime::shared(Path::new("/nowhere/at/all")) else {
            panic!("la bibliothèque n'existe pas");
        };
        assert_eq!(failure.code, "ml_missing");
        assert_eq!(failure.message, "onnxruntime");
    }
}
