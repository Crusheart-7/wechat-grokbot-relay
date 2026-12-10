import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { describe, it } from "node:test";

describe("ops", () => {
  it("ships a nohup run script and the Chinese operator docs", () => {
    const script = fs.readFileSync(new URL("../bin/run.sh", import.meta.url), "utf8");
    assert.match(script, /nohup/);
    assert.match(script, /relay\.pid/);
    assert.match(script, /LOGFILE\.1/);
    execFileSync("bash", ["-n", new URL("../bin/run.sh", import.meta.url).pathname]);
    const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
    assert.match(readme, /eric_webhook\.json/);
    assert.match(readme, /node reply\.mjs/);
    assert.match(readme, /127\.0\.0\.1/);
    assert.match(readme, /ILINK_BASE_URL/);
  });
});
