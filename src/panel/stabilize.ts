// Outil « Stabiliser » du panneau : caméra, lissage, recadrage. Les réglages sont ceux de
// `state.options` (partagés avec « Accrocher le texte »).
import { bobine } from "@bobine/plugin-sdk";
import { say } from "../i18n";
import { MAX_CROP, MIN_CROP } from "../options";
import {
  $,
  change,
  clipOf,
  fillSelect,
  labels,
  numeric,
  runEl,
  setValue,
  state,
  tips,
} from "./shell";
import type { PanelTool } from "./tool";

const cameraEl = $<HTMLSelectElement>("camera");
const smoothingEl = $<HTMLInputElement>("smoothing");
const maxCropEl = $<HTMLInputElement>("max-crop");
const cropEl = $<HTMLInputElement>("crop");

export const stabilizeTool: PanelTool = {
  id: "stabilize",
  choice: "toolStabilize",
  jobTitle: "runStabilize",
  presets: true,

  setup() {
    labels([
      ["camera-label", "fieldCamera"],
      ["smoothing-label", "fieldSmoothing"],
      ["crop-label", "fieldCrop"],
      ["max-crop-label", "fieldMaxCrop"],
    ]);
    tips([
      ["camera-label", "tipCamera"],
      ["smoothing-label", "tipSmoothing"],
      ["crop-label", "tipCrop"],
    ]);
    fillSelect(cameraEl, [
      ["smooth", say("cameraSmooth")],
      ["locked", say("cameraLocked")],
    ]);
    cameraEl.addEventListener("change", () => {
      change({ ...state.options, camera: cameraEl.value === "locked" ? "locked" : "smooth" });
    });
    cropEl.addEventListener("change", () => change({ ...state.options, crop: cropEl.checked }));
    numeric(smoothingEl, 0, 100, (v) => change({ ...state.options, smoothing: v }));
    numeric(maxCropEl, MIN_CROP, MAX_CROP, (v) => change({ ...state.options, maxCrop: v }));
  },

  draw() {
    const o = state.options;
    cameraEl.value = o.camera;
    setValue(smoothingEl, o.smoothing);
    setValue(maxCropEl, o.maxCrop);
    cropEl.checked = o.crop;
    // Un réglage sans effet disparaît : le lissage d'une caméra fixe, le recadrage max sans
    // recadrage.
    $("smoothing-row").hidden = o.camera === "locked";
    $("max-crop-row").hidden = !o.crop;
    runEl.textContent = say("runStabilize");
    runEl.disabled = state.busy;
  },

  run() {
    if (!state.target) return;
    void bobine
      .post({ type: "run", clip: clipOf(state.target).id, options: state.options })
      .catch(() => undefined);
  },
};
