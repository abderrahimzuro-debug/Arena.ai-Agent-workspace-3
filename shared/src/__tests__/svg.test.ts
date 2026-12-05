import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  escapeXml,
  payloadToSvg,
  sanitizeSvg,
  svgToDataUrl,
  tableToSvg,
  textToSvg,
} from "../svg.js";
import type { ArenaPayload } from "../types.js";

const base: ArenaPayload = {
  id: "pl_test",
  kind: "text",
  title: "اختبار",
  createdAt: new Date().toISOString(),
  source: "manual",
};

describe("svg conversion", () => {
  it("escapes XML special characters", () => {
    assert.equal(escapeXml(`<a & "b" 'c'>`), "&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;");
  });

  it("textToSvg produces a valid svg document", () => {
    const svg = textToSvg("سطر أول\nسطر ثانٍ أطول بكثير من السطر الأول لاختبار الالتفاف");
    assert.match(svg, /^<svg xmlns=/);
    assert.match(svg, /سطر أول/);
    assert.match(svg, /<\/svg>$/);
  });

  it("tableToSvg renders header, rows and caption", () => {
    const svg = tableToSvg({
      caption: "المبيعات",
      headers: ["الشهر", "القيمة"],
      rows: [
        ["يناير", "100"],
        ["فبراير", "250"],
      ],
    });
    assert.match(svg, /المبيعات/);
    assert.match(svg, /الشهر/);
    assert.match(svg, /فبراير/);
    assert.match(svg, /250/);
  });

  it("payloadToSvg dispatches by kind", () => {
    const tableSvg = payloadToSvg({
      ...base,
      kind: "table",
      table: { headers: ["A"], rows: [["1"]] },
    });
    assert.match(tableSvg, />A</);
    const rawSvg = payloadToSvg({ ...base, kind: "svg", svg: '<svg width="10"><rect/></svg>' });
    assert.match(rawSvg, /<rect/);
  });

  it("sanitizeSvg strips scripts and handlers", () => {
    const dirty =
      '<svg onload="alert(1)"><script>alert(2)</script><rect onclick="x()"/></svg>';
    const clean = sanitizeSvg(dirty);
    assert.doesNotMatch(clean, /script/i);
    assert.doesNotMatch(clean, /onload/i);
    assert.doesNotMatch(clean, /onclick/i);
    assert.match(clean, /<rect/);
  });

  it("svgToDataUrl base64-encodes", () => {
    const url = svgToDataUrl("<svg></svg>");
    assert.match(url, /^data:image\/svg\+xml;base64,/);
    const decoded = Buffer.from(url.split(",")[1] as string, "base64").toString("utf-8");
    assert.equal(decoded, "<svg></svg>");
  });
});
