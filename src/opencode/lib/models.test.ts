/**
 * Funciones puras de `lib/models.ts` (M1): canal Zen/Go y clasificación de
 * coste. Sin servidor y sin DOM (`isFree`/`isSubscriptionModel` no tocan
 * `localStorage`).
 */

import { describe, expect, it } from "vitest";
import {
  isFree,
  isSubscriptionModel,
  providerChannel,
  providerChannelName,
  providerChannelTag,
  type OcModel,
} from "./models";

function model(overrides: Partial<OcModel>): OcModel {
  return {
    id: "x",
    providerID: "opencode",
    name: "X",
    cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
    limit: { context: 200000, output: 8192 },
    ...overrides,
  };
}

describe("providerChannel", () => {
  it("opencode → zen", () => {
    expect(providerChannel("opencode")).toBe("zen");
  });
  it("opencode-go → go", () => {
    expect(providerChannel("opencode-go")).toBe("go");
  });
  it("cualquier otro proveedor → other", () => {
    expect(providerChannel("anthropic")).toBe("other");
  });
});

describe("providerChannelTag / providerChannelName", () => {
  it("el chip corto es zen/go o el propio providerID", () => {
    expect(providerChannelTag("opencode")).toBe("zen");
    expect(providerChannelTag("opencode-go")).toBe("go");
    expect(providerChannelTag("anthropic")).toBe("anthropic");
  });
  it("el nombre completo es OpenCode Zen / OpenCode Go", () => {
    expect(providerChannelName("opencode")).toBe("OpenCode Zen");
    expect(providerChannelName("opencode-go")).toBe("OpenCode Go");
    expect(providerChannelName("anthropic")).toBe("anthropic");
  });
});

describe("isFree", () => {
  it("coste 0 → gratis", () => {
    expect(isFree(model({}))).toBe(true);
  });
  it("sin coste se considera gratis (lo que habilita el servidor)", () => {
    expect(isFree(model({ cost: [] }))).toBe(true);
  });
  it("coste no nulo → no gratis", () => {
    expect(
      isFree(model({ providerID: "opencode-go", cost: [{ input: 0.15, output: 0.6 }] })),
    ).toBe(false);
  });
});

describe("isSubscriptionModel", () => {
  it("Go con precio de lista → suscripción", () => {
    expect(
      isSubscriptionModel(
        model({ providerID: "opencode-go", id: "deepseek-v4.1-flash", cost: [{ input: 0.15, output: 0.6 }] }),
      ),
    ).toBe(true);
  });
  it("Go gratis (beam-free) → no es suscripción", () => {
    expect(
      isSubscriptionModel(model({ providerID: "opencode-go", id: "beam-free", cost: [{ input: 0, output: 0 }] })),
    ).toBe(false);
  });
  it("Zen gratis → no es suscripción", () => {
    expect(isSubscriptionModel(model({}))).toBe(false);
  });
});
