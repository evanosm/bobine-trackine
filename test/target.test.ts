import type { Project } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import { commandTarget, panelTarget } from "../src/target";
import { SECOND, sequence, textClip, videoClip } from "./fixtures";

/** Projet dont les médias `m-<clip>` sont analysés ; `kinds` pour une image fixe. */
function project(ids: string[], kinds: Record<string, string> = {}): Project {
  return {
    media: ids.map((id) => ({
      id: `m-${id}`,
      path: `/films/${id}.mp4`,
      info: { width: 1920, height: 1080, kind: kinds[id] ?? "video", fps: { num: 30, den: 1 } },
    })),
  } as unknown as Project;
}

describe("ce sur quoi Trackine travaille", () => {
  const text = textClip("titre", "Salut", SECOND);
  const video = videoClip("v1");
  const seq = sequence([
    { kind: "video", clips: [text] },
    { kind: "video", clips: [video] },
  ]);

  it("panneau : un texte sélectionné s'accroche à la vidéo dessous", () => {
    const t = panelTarget(project(["v1"]), seq, ["v1", "titre"]);
    expect("reason" in t ? t.reason : t.action).toBe("follow");
    if (!("reason" in t) && t.action === "follow") expect(t.video.clip.id).toBe("v1");
  });

  it("panneau : un clip vidéo seul se stabilise ; rien de sélectionné, rien à faire", () => {
    const t = panelTarget(project(["v1"]), seq, ["v1"]);
    expect("reason" in t ? t.reason : t.action).toBe("stabilize");
    expect(panelTarget(project(["v1"]), seq, [])).toEqual({ reason: "panelEmpty" });
  });

  it("dit pourquoi : média pas prêt, image fixe, texte sans vidéo dessous", () => {
    expect(panelTarget(project([]), seq, ["v1"])).toEqual({ reason: "notReady" });
    expect(panelTarget(project(["v1"], { v1: "image" }), seq, ["v1"])).toEqual({
      reason: "still",
    });
    const alone = sequence([{ kind: "video", clips: [text] }]);
    expect(panelTarget(project([]), alone, ["titre"])).toEqual({ reason: "noVideoBelow" });
  });

  it("commande : stabilise le clip sous la tête de lecture si rien n'est sélectionné", () => {
    const t = commandTarget("stabilize", project(["v1"]), seq, [], SECOND / 2);
    expect("reason" in t ? t.reason : t.video.clip.id).toBe("v1");
    expect(commandTarget("stabilize", project(["v1"]), seq, [], 10 * SECOND)).toEqual({
      reason: "noVideo",
    });
    expect(commandTarget("follow", project(["v1"]), seq, ["v1"], 0)).toEqual({ reason: "noText" });
  });
});
