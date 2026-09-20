import { describe, expect, it } from "vitest";
import { migrationFilesForDeployment } from "../scripts/lib/fork-migrations.mjs";

const migrations = Array.from({ length: 4 }, (_, index) => ({
  file: `${String(index + 1).padStart(4, "0")}.sql`,
  sha256: "0".repeat(64),
  fromSchema: index,
  toSchema: index + 1,
  compatibleWithPreviousCode: true,
  downtimeRequired: false,
  destructive: false,
  prechecks: ["precheck"],
  postchecks: ["postcheck"],
  recovery: "restore",
  path: `/tmp/${index + 1}.sql`,
  actualSha256: "0".repeat(64),
}));
const manifest = { schemaVersion: 4, baseline: "baseline.sql", migrations };

describe("seleção de migrations do fork", () => {
  it("aplica somente a baseline final em banco novo", () => {
    expect(migrationFilesForDeployment({ currentSchema: 0, freshDatabase: true, manifest }))
      .toEqual([migrations[0]]);
  });

  it("aplica somente upgrades posteriores ao schema existente", () => {
    expect(migrationFilesForDeployment({ currentSchema: 2, freshDatabase: false, manifest }))
      .toEqual([migrations[2], migrations[3]]);
  });
});
