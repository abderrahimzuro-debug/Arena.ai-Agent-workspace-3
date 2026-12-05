#!/usr/bin/env node
/** تحقق سريع من سلامة Manifest V3: حقول إلزامية + وجود كل الملفات المشار إليها. */
"use strict";

const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const manifestPath = path.join(root, "manifest.json");
const errors = [];

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
} catch (err) {
  console.error("✗ manifest.json غير صالح:", err.message);
  process.exit(1);
}

function checkFile(rel, where) {
  if (!fs.existsSync(path.join(root, rel))) {
    errors.push(`ملف مفقود مشار إليه في ${where}: ${rel}`);
  }
}

if (manifest.manifest_version !== 3) errors.push("manifest_version يجب أن يكون 3");
if (!manifest.name) errors.push("name مفقود");
if (!manifest.version) errors.push("version مفقود");
if (!manifest.background || !manifest.background.service_worker) {
  errors.push("background.service_worker مفقود");
} else {
  checkFile(manifest.background.service_worker, "background");
}
if (manifest.action && manifest.action.default_popup) {
  checkFile(manifest.action.default_popup, "action.default_popup");
}
if (manifest.icons) {
  for (const [size, file] of Object.entries(manifest.icons)) checkFile(file, `icons[${size}]`);
}
for (const cs of manifest.content_scripts || []) {
  for (const js of cs.js || []) checkFile(js, "content_scripts.js");
  for (const css of cs.css || []) checkFile(css, "content_scripts.css");
  const arenaOnly = (cs.matches || []).every((m) => m.includes("arena.ai"));
  if (!arenaOnly) errors.push("content_scripts يجب أن تطابق arena.ai فقط: " + JSON.stringify(cs.matches));
}
for (const perm of ["storage", "alarms"]) {
  if (!(manifest.permissions || []).includes(perm)) errors.push(`إذن مفقود: ${perm}`);
}
if (!(manifest.host_permissions || []).some((h) => h.includes("localhost:8787"))) {
  errors.push("host_permissions يجب أن تشمل http://localhost:8787/* للاتصال بالجسر");
}

if (errors.length) {
  console.error("✗ مشاكل في Manifest:");
  for (const e of errors) console.error("  -", e);
  process.exit(1);
}
console.log("✓ Manifest V3 سليم وكل الملفات المشار إليها موجودة.");
