import type { Clip, CopiedKeyframe, PluginCommand } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import {
  followCommands,
  type Pose,
  regionUnderText,
  type TrackResult,
  textSize,
  trustedPoses,
} from "../src/follow";
import { SECOND, STYLE, sequence, textClip, videoClip } from "./fixtures";

const SOURCE = { width: 1920, height: 1080 };
const FRAME = { width: 640, height: 360 };

function pose(t: number, x: number, y: number, confidence: Pose["confidence"] = "reliable"): Pose {
  return { t, x, y, scale: 1, rotation: 0, confidence };
}

function track(poses: Pose[], total = poses.length, lost = false): TrackResult {
  return { width: FRAME.width, height: FRAME.height, total, lost, poses };
}

function keysOf(commands: PluginCommand[]): CopiedKeyframe[] {
  const paste = commands.find((c) => c.type === "PasteKeyframes");
  return paste && paste.type === "PasteKeyframes" ? paste.keys : [];
}

describe("accrocher le texte", () => {
  it("estime la taille d'un texte d'après sa police, ses lignes et sa largeur maximale", () => {
    const one = textSize("Bonjour", STYLE);
    expect(one.height).toBe(120);
    expect(one.width).toBeCloseTo(7 * 58, 6);
    expect(textSize("A\nB", STYLE).height).toBe(240);
    const wrapped = textSize("x".repeat(40), { ...STYLE, max_width: 600 });
    expect(wrapped.width).toBe(600);
    expect(wrapped.height).toBe(4 * 120);
  });

  it("projette la boîte du texte dans les images de la vidéo du dessous", () => {
    const text = textClip("titre", "Salut") as Clip;
    text.props.transform.position = { type: "static", value: { x: 300, y: -150 } };
    const video = videoClip("v1");
    const seq = sequence([
      { kind: "video", clips: [text] },
      { kind: "video", clips: [video] },
    ]);
    const rect = regionUnderText(seq, text, { width: 300, height: 120 }, video, SOURCE, FRAME);
    // Séquence 1920×1080, vidéo plein cadre, images à 1/3 : centre (960 + 300, 540 − 150) / 3.
    expect(rect.x + rect.w / 2).toBeCloseTo(420, 6);
    expect(rect.y + rect.h / 2).toBeCloseTo(130, 6);
    expect(rect.w).toBeCloseTo(100, 6);
    expect(rect.h).toBeCloseTo(40, 6);
  });

  it("déplace le texte comme le point suivi, en pixels de séquence", () => {
    // Le texte commence 1 s après la vidéo : les instants du suivi sont décalés d'autant.
    const text = textClip("titre", "Salut", SECOND, 2 * SECOND) as Clip;
    text.props.transform.position = { type: "static", value: { x: 50, y: 20 } };
    const video = videoClip("v1");
    const seq = sequence([
      { kind: "video", clips: [text] },
      { kind: "video", clips: [video] },
    ]);
    const poses = [pose(1, 100, 100), pose(1.5, 110, 95), pose(2, 100, 120)];
    const commands = followCommands(seq, text, video, SOURCE, track(poses), poses, false);
    expect(commands.map((c) => c.type)).toEqual(["ClearAnimation", "PasteKeyframes"]);
    const keys = keysOf(commands);
    expect(keys.map((k) => k.offset)).toEqual([0, SECOND / 2, SECOND]);
    // 10 px d'image = 30 px de séquence.
    expect(keys[1]?.value).toEqual({ x: 80, y: 5 });
    expect(keys[2]?.value).toEqual({ x: 50, y: 80 });
    expect(keys.every((k) => k.prop === "position")).toBe(true);
  });

  it("suit aussi l'échelle quand le réglage est actif", () => {
    const text = textClip("titre", "Salut");
    const video = videoClip("v1");
    const seq = sequence([
      { kind: "video", clips: [text] },
      { kind: "video", clips: [video] },
    ]);
    const poses = [pose(0, 100, 100), { ...pose(1, 100, 100), scale: 1.5 }];
    const keys = keysOf(followCommands(seq, text, video, SOURCE, track(poses), poses, true));
    expect(keys.filter((k) => k.prop === "scale").map((k) => k.value)).toEqual([1, 1.5]);
  });

  it("s'arrête avant une série d'images douteuses au lieu d'inventer", () => {
    const poses = [
      pose(0, 1, 1),
      pose(1, 1, 1),
      pose(2, 1, 1, "doubtful"),
      pose(3, 1, 1, "doubtful"),
      pose(4, 1, 1, "doubtful"),
      pose(5, 1, 1),
    ];
    const { poses: kept, stopped } = trustedPoses(track(poses));
    expect(kept.map((p) => p.t)).toEqual([0, 1]);
    expect(stopped).toBe(true);
  });

  it("garde une image douteuse isolée et signale un suivi perdu avant la fin", () => {
    const poses = [pose(0, 1, 1), pose(1, 1, 1, "doubtful"), pose(2, 1, 1)];
    expect(trustedPoses(track(poses)).stopped).toBe(false);
    expect(trustedPoses(track(poses, 10, true))).toEqual({ poses, stopped: true });
  });
});
