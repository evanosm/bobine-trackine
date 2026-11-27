import type { Clip, CopiedKeyframe, PluginCommand } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import {
  followCommands,
  type Pose,
  pinTrajectory,
  regionUnderText,
  type TrackResult,
  textSize,
  trackedPath,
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
    const commands = followCommands(seq, text, video, SOURCE, track(poses), poses, {
      scale: false,
      rotation: false,
    });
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
    const keys = keysOf(
      followCommands(seq, text, video, SOURCE, track(poses), poses, {
        scale: true,
        rotation: false,
      }),
    );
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

  it("garde les poses d'une zone cachée puis retrouvée : ce ne sont pas des doutes", () => {
    const poses = [
      pose(0, 1, 1),
      pose(1, 2, 1, "hidden"),
      pose(2, 3, 1, "hidden"),
      pose(3, 4, 1, "hidden"),
      pose(4, 5, 1),
    ];
    expect(trustedPoses(track(poses))).toEqual({ poses, stopped: false });
  });

  it("donne la trajectoire du point suivi en pixels de séquence, prête pour un objet nul", () => {
    const text = textClip("titre", "Salut", SECOND, 2 * SECOND);
    const video = videoClip("v1");
    const seq = sequence([
      { kind: "video", clips: [text] },
      { kind: "video", clips: [video] },
    ]);
    const poses = [pose(1, 320, 180), { ...pose(2, 330, 180), scale: 2, rotation: Math.PI / 2 }];
    const path = trackedPath(seq, text, video, SOURCE, track(poses), poses);
    expect(path.position.map((s) => s.time)).toEqual([0, SECOND]);
    // Centre de l'image analysée = centre de la séquence ; 10 px d'image = 30 px de séquence.
    expect(path.position[0]?.value).toEqual({ x: 0, y: 0 });
    expect(path.position[1]?.value).toEqual({ x: 30, y: 0 });
    expect(path.rotation?.map((s) => s.value)).toEqual([0, 90]);
    expect(path.scale?.map((s) => s.value)).toEqual([1, 2]);
  });

  it("fait tourner et grandir le texte avec la zone en gardant son écart au point suivi", () => {
    const text = textClip("titre", "Salut") as Clip;
    text.props.transform.position = { type: "static", value: { x: 100, y: 0 } };
    const path = {
      position: [
        { time: 0, value: { x: 0, y: 0 } },
        { time: SECOND, value: { x: 10, y: 0 } },
      ],
      rotation: [
        { time: 0, value: 0 },
        { time: SECOND, value: 90 },
      ],
      scale: [
        { time: 0, value: 1 },
        { time: SECOND, value: 2 },
      ],
    };
    const pinned = pinTrajectory(text, path, { scale: true, rotation: true });
    // Écart (100, 0) tourné de 90° dans le sens horaire (y vers le bas) et doublé : (0, 200).
    expect(pinned.position[1]?.value.x).toBeCloseTo(10, 9);
    expect(pinned.position[1]?.value.y).toBeCloseTo(200, 9);
    expect(pinned.rotation?.[1]?.value).toBe(90);
    expect(pinned.scale?.[1]?.value).toBe(2);
    const still = pinTrajectory(text, path, { scale: false, rotation: false });
    expect(still.position[1]?.value).toEqual({ x: 110, y: 0 });
    expect(still.rotation).toBeUndefined();
    expect(still.scale).toBeUndefined();
  });
});
