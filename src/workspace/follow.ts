// Outil « Accrocher le texte » de l'espace de suivi (un texte posé sur une vidéo) : suivre la taille et la
// rotation, sortie (le texte lui-même ou un objet nul). Dessine la zone suivie sur l'image.
import { activeSequence, bobine } from "@bobine/plugin-sdk";
import { regionUnderText, textSize } from "../follow";
import { say } from "../i18n";
import { type Output, outputsFor } from "../options";
import { toCanvas } from "../panelGeometry";
import { $, change, clipOf, fillSelect, labels, runEl, state } from "./shell";
import type { PanelTool } from "./tool";

const outputEl = $<HTMLSelectElement>("output");
const scaleEl = $<HTMLInputElement>("scale");
const rotationEl = $<HTMLInputElement>("rotation");

/** Sorties que cette version de Bobine sait faire (l'objet nul dès la 0.5). */
let outputs: Output[] = outputsFor(false);

function setOutputs(next: Output[]): void {
  outputs = next;
  fillSelect(
    outputEl,
    outputs.map((o) => [o, say(o === "clip" ? "outputClip" : "outputNull")]),
  );
}

export const followTool: PanelTool = {
  id: "follow",
  short: "shortFollow",
  line: "lineFollow",
  presets: true,

  setup() {
    labels([
      ["follow-label", "fieldFollow"],
      ["scale-label", "followScale"],
      ["rotation-label", "followRotation"],
      ["output-label", "fieldOutput"],
    ]);
    setOutputs(outputs);
    outputEl.addEventListener("change", () => {
      const output = outputs.find((o) => o === outputEl.value);
      if (output) change({ ...state.options, output });
    });
    scaleEl.addEventListener("change", () => change({ ...state.options, scale: scaleEl.checked }));
    rotationEl.addEventListener("change", () =>
      change({ ...state.options, rotation: rotationEl.checked }),
    );
  },

  ready() {
    setOutputs(outputsFor(state.canNull));
    if (!outputs.includes(state.options.output))
      state.options = { ...state.options, output: "clip" };
  },

  draw() {
    const o = state.options;
    scaleEl.checked = o.scale;
    rotationEl.checked = o.rotation;
    outputEl.value = o.output;
    // La sortie disparaît tant qu'il n'y en a qu'une.
    $("output-row").hidden = outputs.length < 2;
    runEl.textContent = say("runFollow");
    runEl.disabled = state.busy;
  },

  drawFrame(ctx, view, accent, ratio) {
    const t = state.target;
    if (t?.action !== "follow" || t.text.clip.source.type !== "text") return;
    // Texte : la zone qu'il recouvre, celle qui sera suivie.
    const sequence = activeSequence(state.project);
    if (!sequence) return;
    const source = { width: t.media.info.width, height: t.media.info.height };
    const { text, style } = t.text.clip.source;
    const r = regionUnderText(
      sequence,
      t.text.clip,
      textSize(text, style),
      t.video.clip,
      source,
      source,
    );
    const a = toCanvas(view, { x: r.x, y: r.y });
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2 * ratio;
    ctx.strokeRect(a.x, a.y, r.w * view.k, r.h * view.k);
  },

  run() {
    if (!state.target) return;
    void bobine
      .post({ type: "run", clip: clipOf(state.target).id, options: state.options })
      .catch(() => undefined);
  },
};
