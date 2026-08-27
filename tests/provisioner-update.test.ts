import { describe, expect, it } from "vitest";
import { requiresReleaseDeployment, shouldIncludeInitialActorMigrations } from "../provisioner/src/engine";

describe("atualização da instalação rápida", () => {
  it("não republica a mesma versão já concluída", () => {
    expect(requiresReleaseDeployment({ status: "complete", release_version: "1.0.0-rc.51" }, "1.0.0-rc.51")).toBe(false);
  });

  it("publica uma release nova mesmo quando a instalação anterior está concluída", () => {
    expect(requiresReleaseDeployment({ status: "complete", release_version: "1.0.0-rc.49" }, "1.0.0-rc.51")).toBe(true);
  });

  it.each(["planned", "running", "failed", "rolled_back"] as const)("retoma instalação em estado %s", (status) => {
    expect(requiresReleaseDeployment({ status, release_version: "1.0.0-rc.51" }, "1.0.0-rc.51")).toBe(true);
  });

  it("publica quando ainda não existe instalação", () => {
    expect(requiresReleaseDeployment(null, "1.0.0-rc.51")).toBe(true);
  });

  it("declara as classes Durable Objects somente no primeiro deploy", () => {
    expect(shouldIncludeInitialActorMigrations(false)).toBe(true);
    expect(shouldIncludeInitialActorMigrations(true)).toBe(false);
  });
});
