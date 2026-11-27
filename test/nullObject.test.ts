import { type Bobine, BobineError } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import { canCreateNull } from "../src/nullObject";

/** Faux Bobine dont `call` répond par `answer` et retient les appels. */
function fake(answer: (method: string, params: unknown) => unknown) {
  const calls: [string, unknown][] = [];
  const bobine = {
    call: async (method: string, params: unknown) => {
      calls.push([method, params]);
      return answer(method, params);
    },
  } as unknown as Bobine;
  return { bobine, calls };
}

describe("objet nul de Bobine", () => {
  it("sait que Bobine 0.5 crée des nuls : la méthode refuse seulement des paramètres vides", async () => {
    const v05 = fake(() => {
      throw new BobineError("invalid_params", "a non-empty label is required");
    });
    const v04 = fake(() => {
      throw new BobineError("unknown_method", "unknown method project.null.create");
    });
    expect(await canCreateNull(v05.bobine)).toBe(true);
    expect(await canCreateNull(v04.bobine)).toBe(false);
    expect(v05.calls).toEqual([["project.null.create", {}]]);
  });
});
