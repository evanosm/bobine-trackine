import { describe, expect, it } from "vitest";
import { findClip, fitOf, numberAt, placement, videoClipAt } from "../src/model";
import { SECOND, sequence, textClip, videoClip } from "./fixtures";

describe("lecture du projet", () => {
  it("trouve le clip vidéo le plus haut sous un instant, en sautant les pistes demandées", () => {
    const top = videoClip("haut", 0, 2 * SECOND);
    const bottom = videoClip("bas");
    const seq = sequence([
      { kind: "video", clips: [top] },
      { kind: "video", clips: [bottom] },
    ]);
    expect(videoClipAt(seq, SECOND)?.clip.id).toBe("haut");
    expect(videoClipAt(seq, 3 * SECOND)?.clip.id).toBe("bas");
    expect(videoClipAt(seq, SECOND, 1)?.clip.id).toBe("bas");
    expect(videoClipAt(seq, 5 * SECOND)).toBeNull();
  });

  it("ignore un texte quand il cherche une vidéo", () => {
    const seq = sequence([{ kind: "video", clips: [textClip("titre", "Bonjour")] }]);
    expect(videoClipAt(seq, 0)).toBeNull();
    expect(findClip(seq, "titre")?.trackIndex).toBe(0);
  });

  it("interpole une valeur animée entre deux images clés", () => {
    const anim = {
      type: "keyframed" as const,
      value: [
        { time: 0, value: 1, easing: { type: "linear" as const } },
        { time: 100, value: 3, easing: { type: "linear" as const } },
      ],
    };
    expect(numberAt(anim, -5)).toBe(1);
    expect(numberAt(anim, 50)).toBe(2);
    expect(numberAt(anim, 500)).toBe(3);
  });

  it("ajuste un média 4K dans une séquence 1080p", () => {
    expect(fitOf(sequence([]), { width: 3840, height: 2160 })).toBe(0.5);
  });

  it("place un calque puis le ramène à sa source sans écart (échelle, rotation, ancre)", () => {
    const place = placement(
      {
        position: { x: 120, y: -40 },
        scale: 1.3,
        scaleXy: { x: 1, y: 1 },
        rotation: 17,
        anchor: { x: 30, y: -10 },
      },
      0.5,
    );
    const p = { x: 210, y: -95 };
    const back = place.toSource(place.toSequence(p));
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.y).toBeCloseTo(p.y, 9);
  });
});
