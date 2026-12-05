import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateArenaPayload, inferKind } from "../validation.js";

describe("validateArenaPayload", () => {
  it("accepts a text payload and fills id/title", () => {
    const r = validateArenaPayload({ kind: "text", text: "مرحبا بالعالم" });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.match(r.value.id, /^pl_/);
      assert.match(r.value.title, /مرحبا/);
      assert.equal(r.value.kind, "text");
    }
  });

  it("rejects empty text payload", () => {
    const r = validateArenaPayload({ kind: "text", text: "   " });
    assert.equal(r.ok, false);
  });

  it("normalizes table rows to header width", () => {
    const r = validateArenaPayload({
      kind: "table",
      table: { headers: ["أ", "ب"], rows: [["1"], ["2", "3", "extra"]] },
    });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.deepEqual(r.value.table?.headers, ["أ", "ب"]);
      assert.deepEqual(r.value.table?.rows, [
        ["1", ""],
        ["2", "3"],
      ]);
    }
  });

  it("rejects svg without <svg> tag", () => {
    const r = validateArenaPayload({ kind: "svg", svg: "not markup" });
    assert.equal(r.ok, false);
  });

  it("infers kind when kind is missing", () => {
    assert.equal(inferKind({ table: { headers: [], rows: [] } }), "table");
    assert.equal(inferKind({ text: "x", imageUrl: "https://a.b/c.png" }), "mixed");
    const r = validateArenaPayload({ imageUrl: "https://example.com/a.png" });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.value.kind, "image");
  });

  it("rejects non-object input", () => {
    assert.equal(validateArenaPayload("hello").ok, false);
    assert.equal(validateArenaPayload(null).ok, false);
    assert.equal(validateArenaPayload([1, 2]).ok, false);
  });
});
