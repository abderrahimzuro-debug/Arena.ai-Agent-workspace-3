import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ArenaPayload } from "@arena-canva/shared";
import { canRenderAsSvg, describeInsertPlan } from "../plan.js";

const base: ArenaPayload = {
  id: "pl_t",
  kind: "text",
  title: "اختبار",
  createdAt: new Date().toISOString(),
  source: "manual",
};

describe("describeInsertPlan", () => {
  it("native text → richtext step", () => {
    const plan = describeInsertPlan({ ...base, kind: "text", text: "مرحبا" });
    assert.equal(plan[0]?.element, "richtext");
  });

  it("native table → table step", () => {
    const plan = describeInsertPlan({
      ...base,
      kind: "table",
      table: { headers: ["أ"], rows: [["1"]] },
    });
    assert.ok(plan.some((s) => s.element === "table"));
  });

  it("native mixed → multiple steps in order", () => {
    const plan = describeInsertPlan({
      ...base,
      kind: "mixed",
      text: "نص",
      table: { headers: ["أ"], rows: [["1"]] },
      imageUrl: "https://example.com/a.png",
    });
    assert.deepEqual(
      plan.map((s) => s.element),
      ["richtext", "table", "image"],
    );
  });

  it("svg mode converts tables to svg-image, png mode to png-image", () => {
    const tablePayload: ArenaPayload = {
      ...base,
      kind: "table",
      table: { headers: ["أ"], rows: [["1"]] },
    };
    assert.equal(describeInsertPlan(tablePayload, "svg")[0]?.element, "svg-image");
    assert.equal(describeInsertPlan(tablePayload, "png")[0]?.element, "png-image");
  });

  it("image payloads stay native images even in svg mode", () => {
    const img: ArenaPayload = { ...base, kind: "image", imageUrl: "https://example.com/a.png" };
    assert.equal(describeInsertPlan(img, "svg")[0]?.element, "image");
    assert.equal(canRenderAsSvg(img), false);
    assert.equal(canRenderAsSvg({ ...base, text: "x" }), true);
  });
});
