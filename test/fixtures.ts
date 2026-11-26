// Clips et séquences minimaux pour les tests (seuls les champs lus par le plugin comptent).
import type { Clip, Sequence, TextStyle, Track } from "@bobine/plugin-sdk";

export const SECOND = 705_600_000;

export function videoClip(id: string, start = 0, duration = 4 * SECOND): Clip {
  return {
    id,
    duration,
    enabled: true,
    timeline_start: start,
    source_in: 0,
    source: { type: "media", id: `m-${id}` },
    props: {
      volume_db: { type: "static", value: 0 },
      opacity: { type: "static", value: 1 },
      transform: {
        position: { type: "static", value: { x: 0, y: 0 } },
        scale: { type: "static", value: 1 },
        rotation: { type: "static", value: 0 },
      },
    },
  } as Clip;
}

export const STYLE = {
  font_size: 100,
  uppercase: false,
  letter_spacing: 0,
  line_height: 1.2,
  max_width: 0,
} as TextStyle;

export function textClip(id: string, text: string, start = 0, duration = 2 * SECOND): Clip {
  return {
    ...videoClip(id, start, duration),
    source: { type: "text", text, style: STYLE },
  } as Clip;
}

export function sequence(tracks: { kind: "video" | "audio"; clips: Clip[] }[]): Sequence {
  return {
    id: "s1",
    name: "Séquence",
    width: 1920,
    height: 1080,
    fps: { num: 30, den: 1 },
    sample_rate: 48_000,
    markers: [],
    tracks: tracks.map(
      (t, i): Track => ({
        id: `t${i}`,
        kind: t.kind,
        name: `Piste ${i}`,
        muted: false,
        solo: false,
        locked: false,
        clips: t.clips,
      }),
    ),
  };
}
