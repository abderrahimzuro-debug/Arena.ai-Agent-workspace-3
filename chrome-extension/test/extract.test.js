"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const Extract = require("../lib/extract.js");

describe("extract helpers", () => {
  it("normalizeTableData pads short rows and trims long ones", () => {
    const t = Extract.normalizeTableData(
      ["الشهر", "القيمة"],
      [
        ["يناير"],
        ["فبراير", "250", "زائد"],
      ],
    );
    assert.deepEqual(t.headers, ["الشهر", "القيمة"]);
    assert.deepEqual(t.rows, [
      ["يناير", ""],
      ["فبراير", "250"],
    ]);
  });

  it("buildPayload infers mixed kind when table + text present", () => {
    const p = Extract.buildPayload({
      text: "نص مصاحب",
      table: { headers: ["أ"], rows: [["1"]] },
    });
    assert.equal(p.kind, "mixed");
    assert.match(p.id, /^pl_/);
    assert.equal(p.source, "chrome-extension");
  });

  it("buildPayload infers table kind and uses caption as title", () => {
    const p = Extract.buildPayload({
      table: { caption: "مبيعات الربع", headers: ["أ"], rows: [["1"]] },
    });
    assert.equal(p.kind, "table");
    assert.equal(p.title, "مبيعات الربع");
  });

  it("fingerprints are stable and content-sensitive", () => {
    const a = Extract.buildPayload({ text: "نفس النص" });
    const b = Extract.buildPayload({ text: "نفس النص" });
    const c = Extract.buildPayload({ text: "نص مختلف" });
    assert.equal(Extract.payloadFingerprint(a), Extract.payloadFingerprint(b));
    assert.notEqual(Extract.payloadFingerprint(a), Extract.payloadFingerprint(c));
    assert.equal(Extract.simpleHash("abc"), Extract.simpleHash("abc"));
  });

  it("inferKind covers svg/image/code", () => {
    assert.equal(Extract.inferKind({ svg: "<svg/>" }), "svg");
    assert.equal(Extract.inferKind({ imageUrl: "https://x/y.png" }), "image");
    assert.equal(Extract.inferKind({ code: { code: "x=1" } }), "code");
    assert.equal(Extract.inferKind({}), "text");
  });
});
