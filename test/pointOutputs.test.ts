import type { Clip, CopiedKeyframe, PluginCommand, Project, Vec2 } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import {
  cornerOffsets,
  cornerPinCommands,
  cornerPinSupported,
  cornersOf,
  freeEffectId,
  minimumVersion,
} from "../src/cornerPin";
import {
  clipLocal,
  mediaTime,
  nullRequests,
  stabilizeByPoints,
  stabilizeCorrections,
  transformCommands,
} from "../src/pointOutputs";
import type { TrackPoint } from "../src/points";
import { SECOND, sequence, textClip, videoClip } from "./fixtures";

const SOURCE = { width: 1920, height: 1080 };
const TOL = 1 / 60;

/** Point dont le point d'attache est à `at(k)` (pixels de séquence, origine au centre) à k / 30 s. */
function point(id: string, frames: number, at: (k: number) => Vec2): TrackPoint {
  return {
    id,
    feature: { w: 20, h: 20 },
    search: { w: 60, h: 60 },
    attach: { x: 0, y: 0 },
    samples: Array.from({ length: frames }, (_, k) => {
      const p = at(k);
      return { t: k / 30, x: p.x + 960, y: p.y + 540, c: 0.95, state: "tracked" as const };
    }),
  };
}

function keysOf(commands: PluginCommand[]): CopiedKeyframe[] {
  const paste = commands.find((c) => c.type === "PasteKeyframes");
  return paste && paste.type === "PasteKeyframes" ? paste.keys : [];
}

function valueAt(keys: CopiedKeyframe[], prop: string, offset: number): unknown {
  return keys.find((k) => k.prop === prop && Math.abs(k.offset - offset) < 2)?.value;
}

const rotate = (p: Vec2, degrees: number): Vec2 => {
  const r = (degrees * Math.PI) / 180;
  return { x: Math.cos(r) * p.x - Math.sin(r) * p.y, y: Math.sin(r) * p.x + Math.cos(r) * p.y };
};

describe("sorties du suivi de points", () => {
  const video = videoClip("v1");
  const seq = sequence([{ kind: "video", clips: [video] }]);

  it("passe du temps du média au temps du clip, rognage et vitesse compris", () => {
    const trimmed = {
      ...video,
      source_in: 2 * SECOND,
      props: { ...video.props, speed: { type: "constant", rate: 2 } },
    };
    expect(clipLocal(trimmed as Clip, 4)).toBe(SECOND);
    expect(mediaTime(trimmed as Clip, SECOND)).toBe(4);
  });

  it("stabiliser à un point annule son mouvement par la position du clip", () => {
    const p = point("p1", 4, (k) => ({ x: 10 * k, y: 5 * k }));
    const commands = stabilizeByPoints(seq, video, SOURCE, [p], TOL);
    const keys = keysOf(commands);
    expect(keys.every((k) => k.prop === "position")).toBe(true);
    const at3 = valueAt(keys, "position", Math.round((3 * SECOND) / 30)) as Vec2;
    expect(at3.x).toBeCloseTo(-30, 3);
    expect(at3.y).toBeCloseTo(-15, 3);
  });

  it("stabiliser à deux points annule aussi la rotation et le zoom du segment", () => {
    const a = point("p1", 3, (k) => rotate({ x: -100, y: 0 }, 5 * k));
    const b = point("p2", 3, (k) => rotate({ x: 100 * (1 + 0.1 * k), y: 0 }, 5 * k));
    const corrections = stabilizeCorrections(video, SOURCE, [a, b], TOL);
    expect(corrections[2]?.rotation).toBeCloseTo((-10 * Math.PI) / 180, 6);
    expect(corrections[2]?.scale).toBeCloseTo(200 / 220, 6);
    const keys = keysOf(stabilizeByPoints(seq, video, SOURCE, [a, b], TOL));
    expect(valueAt(keys, "rotation", Math.round((2 * SECOND) / 30))).toBeCloseTo(-10, 3);
  });

  it("transformer : la cible garde son écart au point et le suit, sur un axe si on le demande", () => {
    const title = { ...textClip("t1", "Titre", 0, 4 * SECOND) };
    title.props = {
      ...title.props,
      transform: {
        ...title.props.transform,
        position: { type: "static", value: { x: 50, y: 20 } },
      },
    };
    const p = point("p1", 3, (k) => ({ x: 7 * k, y: -4 * k }));
    const both = keysOf(
      transformCommands(
        seq,
        video,
        SOURCE,
        [p],
        title,
        { axes: "xy", rotation: false, scale: false },
        TOL,
      ),
    );
    const at2 = valueAt(both, "position", Math.round((2 * SECOND) / 30)) as Vec2;
    expect(at2.x).toBeCloseTo(64, 3);
    expect(at2.y).toBeCloseTo(12, 3);
    const onlyX = keysOf(
      transformCommands(
        seq,
        video,
        SOURCE,
        [p],
        title,
        { axes: "x", rotation: false, scale: false },
        TOL,
      ),
    );
    const x2 = valueAt(onlyX, "position", Math.round((2 * SECOND) / 30)) as Vec2;
    expect(x2.x).toBeCloseTo(64, 3);
    expect(x2.y).toBeCloseTo(20, 3);
  });

  it("transformer à deux points fait tourner et grandir la cible autour du point 1", () => {
    const title = textClip("t1", "Titre", 0, 4 * SECOND);
    const a = point("p1", 2, () => ({ x: 0, y: 0 }));
    const b = point("p2", 2, (k) => (k === 0 ? { x: 100, y: 0 } : { x: 0, y: 200 }));
    const keys = keysOf(
      transformCommands(
        seq,
        video,
        SOURCE,
        [a, b],
        title,
        { axes: "xy", rotation: true, scale: true },
        TOL,
      ),
    );
    const offset = Math.round(SECOND / 30);
    expect(valueAt(keys, "rotation", offset)).toBeCloseTo(90, 3);
    expect(valueAt(keys, "scale", offset)).toBeCloseTo(2, 3);
  });

  it("une cible qui commence plus tard reçoit des instants relatifs à son début", () => {
    const late = textClip("t2", "Tard", SECOND, SECOND);
    const p = point("p1", 60, (k) => ({ x: k, y: 0 }));
    const keys = keysOf(
      transformCommands(
        seq,
        video,
        SOURCE,
        [p],
        late,
        { axes: "xy", rotation: false, scale: false },
        TOL,
      ),
    );
    expect(Math.min(...keys.map((k) => k.offset))).toBe(0);
    const paste = transformCommands(
      seq,
      video,
      SOURCE,
      [p],
      late,
      {
        axes: "xy",
        rotation: false,
        scale: false,
      },
      TOL,
    ).find((c) => c.type === "PasteKeyframes");
    expect(paste && paste.type === "PasteKeyframes" ? paste.at : -1).toBe(0);
  });

  it("brut : un objet nul par point, qui porte la position de son point d'attache", () => {
    const a = point("p1", 3, (k) => ({ x: 10 * k, y: 0 }));
    const b = point("p2", 3, (k) => ({ x: 0, y: 10 * k }));
    const requests = nullRequests((id) => `Point ${id}`, seq, video, SOURCE, [a, b], TOL);
    expect(requests.map((r) => r.label)).toEqual(["Point p1", "Point p2"]);
    const last = requests[1]?.keys?.find((k) => k.offset === Math.round((2 * SECOND) / 30));
    expect(last?.value).toEqual({ x: 0, y: 20 });
    expect(requests[0]?.children).toEqual([]);
  });
});

describe("coins (effet corner_pin)", () => {
  const video = videoClip("v1");
  const target = videoClip("v2");
  const seq = sequence([
    { kind: "video", clips: [target] },
    { kind: "video", clips: [video] },
  ]);
  const w = 960;
  const h = 540;

  it("trois points parallèles déduisent le quatrième coin", () => {
    const corners = cornersOf([
      { x: 0, y: 0 },
      { x: 10, y: 1 },
      { x: 2, y: 8 },
    ]);
    expect(corners?.[2]).toEqual({ x: 12, y: 9 });
    expect(cornersOf([{ x: 0, y: 0 }])).toBeNull();
  });

  it("des coins sur ceux du cadre ne déplacent rien ; décalés, ils se déplacent d'autant", () => {
    const home: [Vec2, Vec2, Vec2, Vec2] = [
      { x: -w, y: -h },
      { x: w, y: -h },
      { x: w, y: h },
      { x: -w, y: h },
    ];
    const zero = cornerOffsets(seq, target, SOURCE, 0, home);
    expect(Object.values(zero).every((v) => Math.abs(v) < 1e-9)).toBe(true);
    const moved = cornerOffsets(
      seq,
      target,
      SOURCE,
      0,
      home.map((c) => ({ x: c.x + 10, y: c.y - 4 })) as [Vec2, Vec2, Vec2, Vec2],
    );
    expect(moved.tl_x).toBeCloseTo(10, 9);
    expect(moved.br_y).toBeCloseTo(-4, 9);
  });

  it("les déplacements sont en pixels de la source, avant la transformation du clip", () => {
    const small = { ...target };
    small.props = {
      ...target.props,
      transform: { ...target.props.transform, scale: { type: "static", value: 0.5 } },
    };
    // À l'échelle 0,5, la source couvre ± 480 × 270 px de séquence : viser ± 960 × 540 double
    // la taille, soit des coins déplacés de 960 × 540 px de la source.
    const offsets = cornerOffsets(seq, small, SOURCE, 0, [
      { x: -w, y: -h },
      { x: w, y: -h },
      { x: w, y: h },
      { x: -w, y: h },
    ]);
    expect(offsets.tl_x).toBeCloseTo(-960, 6);
    expect(offsets.br_y).toBeCloseTo(540, 6);
  });

  it("quatre points posent l'effet et l'animent, d'un seul ajout et d'un seul collage", () => {
    const at = (cx: number, cy: number) =>
      point(`p${cx}${cy}`, 3, (k) => ({ x: cx * w + 5 * k, y: cy * h }));
    const points = [at(-1, -1), at(1, -1), at(-1, 1), at(1, 1)].map((p, i) => ({
      ...p,
      id: `p${i + 1}`,
    }));
    const commands = cornerPinCommands(seq, video, SOURCE, points, target, SOURCE, TOL);
    expect(commands[0]).toEqual({
      type: "AddEffect",
      clips: ["v2"],
      effect: "trackine-coins",
      kind: "corner_pin",
      preset: "none",
      index: null,
    });
    const paste = commands[1];
    const keys: CopiedKeyframe[] = paste && paste.type === "PasteKeyframes" ? paste.keys : [];
    const param = (k: CopiedKeyframe) =>
      typeof k.prop === "object" && "effect" in k.prop ? k.prop.effect.param : "";
    expect(keys.filter((k) => param(k) === "tl_x").map((k) => k.value)).toEqual([0, 10]);
    expect(keys.filter((k) => param(k) === "br_y").map((k) => k.value)).toEqual([0, 0]);
    expect(cornerPinCommands(seq, video, SOURCE, points.slice(0, 2), target, SOURCE, TOL)).toEqual(
      [],
    );
  });

  it("un id d'effet libre est choisi sur la cible", () => {
    const busy = {
      ...target,
      props: { ...target.props, effects: [{ id: "trackine-coins", kind: "corner_pin" }] },
    };
    expect(freeEffectId(busy as Clip)).toBe("trackine-coins-2");
  });

  it("l'option n'existe que si Bobine 0.6.4 est garantie, sans rien envoyer à Bobine", () => {
    expect(minimumVersion(">=0.6.4")).toEqual([0, 6, 4]);
    expect(cornerPinSupported(">=0.4.2", null)).toBe(false);
    expect(cornerPinSupported(">=0.6.4", null)).toBe(true);
    expect(cornerPinSupported(">=1.0.0", null)).toBe(true);
    const withPin = {
      sequences: [
        {
          tracks: [
            {
              clips: [
                {
                  ...target,
                  props: { ...target.props, effects: [{ id: "x", kind: "corner_pin" }] },
                },
              ],
            },
          ],
        },
      ],
    } as unknown as Project;
    expect(cornerPinSupported(">=0.4.2", withPin)).toBe(true);
  });
});
