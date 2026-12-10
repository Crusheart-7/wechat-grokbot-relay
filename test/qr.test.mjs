import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ECC,
  REMAINDER,
  countFreeModules,
  encodeQr,
  encodeQrPng,
  formatBits,
  terminalFromModules,
  totalCodewords,
  versionBits,
} from "../src/qr/qrcode.mjs";

describe("offline QR", () => {
  it("matches known format and version bit strings", () => {
    assert.equal(formatBits("M", 0), 0x5412);
    assert.equal(formatBits("L", 0), 0x77c4);
    assert.equal(versionBits(7), 0x07c94);
    assert.equal(versionBits(8), 0x085bc);
  });

  it("reserves the right number of data modules for every version", () => {
    for (let version = 1; version <= 40; version += 1) {
      const free = countFreeModules(version);
      const expected = totalCodewords(version, "M") * 8 + REMAINDER[version];
      assert.equal(free, expected, `version ${version}`);
      const [ec, n1, d1, n2, d2] = ECC.M[version];
      assert.equal(n1 * d1 + n2 * d2 + ec * (n1 + n2), totalCodewords(version, "M"));
    }
  });

  it("renders a version-1 matrix and a real PNG", () => {
    const qr = encodeQr("HELLO");
    assert.equal(qr.version, 1);
    assert.equal(qr.size, 21);
    assert.equal(qr.modules[0][0], true);
    assert.equal(qr.modules[1][1], false);
    assert.equal(qr.modules[3][3], true);
    assert.equal(qr.modules[0][20], true);
    assert.equal(qr.modules[20][0], true);
    const { png } = encodeQrPng("HELLO");
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    const text = terminalFromModules(qr.modules);
    assert.match(text, /\x1b\[40m/);
    assert.match(text, /\x1b\[47m/);
    assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR");
    assert.equal(png.readUInt32BE(16), (qr.size + 8) * 4);
  });
});
