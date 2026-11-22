#!/usr/bin/env node
/**
 * QA de las funciones puras de los adjuntos (`docs/plan-adjuntos.md`).
 *
 * Sin app y sin modelo: se comprueba sólo lo verificable en Node — clasificación
 * (D-A1), tope y tamaño legible (D-A2), la línea de referencia y su parseo (D-A1),
 * el marcador de opencode (D-A8) y el mapa `files` del servidor → chips.
 *
 * Se ejecuta: `npm run qa-attachments`
 */

import assert from "node:assert/strict";
import {
  attachmentRefLine,
  base64Of,
  classify,
  dataUrlBytes,
  filesToOc,
  fmtSize,
  markerText,
  nameFromPath,
  splitRefLine,
} from "../src/lib/attachmentsRefs.ts";
import { attachmentsFromOc, toUiMessages } from "../src/opencode/lib/adapters.ts";

const results = [];

function pass(name, fn) {
  try {
    fn();
    results.push(`PASS ${name}`);
  } catch (error) {
    results.push(`FAIL ${name}: ${error.message}`);
  }
}

pass("classify: imagen frente a referencia (D-A1)", () => {
  assert.equal(classify("image/png"), "image");
  assert.equal(classify("image/jpeg"), "image");
  assert.equal(classify("text/plain"), "file");
  assert.equal(classify("application/pdf"), "file");
});

pass("fmtSize: B / KB / MB", () => {
  assert.equal(fmtSize(0), "0 B");
  assert.equal(fmtSize(512), "512 B");
  assert.equal(fmtSize(4300), "4.2 KB");
  assert.equal(fmtSize(20 * 1024 * 1024), "20.0 MB");
});

pass("dataUrlBytes y base64Of", () => {
  const url = "data:image/png;base64,iVBORw0KGg==";
  assert.equal(base64Of(url), "iVBORw0KGg==");
  // 12 chars de base64 → 9 bytes reales.
  assert.equal(dataUrlBytes(url), 9);
  assert.equal(dataUrlBytes("sin coma"), 8);
});

pass("attachmentRefLine y splitRefLine (roundtrip, D-A1)", () => {
  const body = "Mira el log";
  const text = body + attachmentRefLine(["/tmp/a.log", "~/docs/notas.md"]);
  assert.equal(text, "Mira el log\n\nArchivo adjunto: /tmp/a.log\nArchivo adjunto: ~/docs/notas.md");
  const split = splitRefLine(text);
  assert.equal(split.body, body);
  assert.deepEqual(split.paths, ["/tmp/a.log", "~/docs/notas.md"]);
  assert.equal(attachmentRefLine([]), "");
  assert.deepEqual(splitRefLine("sin adjuntos").paths, []);
});

pass("nameFromPath", () => {
  assert.equal(nameFromPath("/tmp/a/log.txt"), "log.txt");
  assert.equal(nameFromPath("~/docs/notas.md/"), "notas.md");
});

pass("markerText de opencode (D-A8)", () => {
  assert.equal(markerText([{ kind: "image", name: "foto.png", mime: "image/png", dataUrl: "data:image/png;base64,AA" }]), "[imagen adjunta]");
  assert.equal(
    markerText([
      { kind: "image", name: "a.png", mime: "image/png", dataUrl: "data:image/png;base64,AA" },
      { kind: "image", name: "b.png", mime: "image/png", dataUrl: "data:image/png;base64,BB" },
    ]),
    "[2 imágenes adjuntas]",
  );
  assert.equal(markerText([{ kind: "file", name: "log.txt", path: "/tmp/log.txt", size: 12 }]), "[fichero adjunto: log.txt]");
  assert.equal(markerText([]), "");
});

pass("filesToOc: data: para imagen y file:// para referencia", () => {
  const out = filesToOc([
    { kind: "image", name: "foto.png", mime: "image/png", dataUrl: "data:image/png;base64,AA", path: "/tmp/foto.png", size: 3 },
    { kind: "file", name: "log.txt", path: "/tmp/log.txt", size: 12 },
  ]);
  assert.deepEqual(out, [
    { uri: "data:image/png;base64,AA", name: "foto.png" },
    { uri: "file:///tmp/log.txt", name: "log.txt" },
  ]);
});

pass("attachmentsFromOc: string y objeto", () => {
  assert.deepEqual(attachmentsFromOc(["data:image/png;base64,AAAA"]), [
    { kind: "image", name: "imagen", mime: "image/png", dataUrl: "data:image/png;base64,AAAA", size: 3 },
  ]);
  assert.deepEqual(attachmentsFromOc(["file:///tmp/log.txt"]), [
    { kind: "file", name: "log.txt", path: "/tmp/log.txt", size: 0 },
  ]);
  assert.deepEqual(attachmentsFromOc([{ url: "file:///tmp/a%20b.txt", name: "alias", size: 7 }]), [
    { kind: "file", name: "alias", path: "/tmp/a b.txt", size: 7 },
  ]);
  assert.deepEqual(attachmentsFromOc([null, "", {}]), []);
});

pass("toUiMessages: mensaje solo-adjunto (D-A8)", () => {
  const messages = toUiMessages([
    { id: "m1", type: "user", time: { created: 1000 }, text: "[imagen adjunta]", files: ["data:image/png;base64,AAAA"] },
  ]);
  assert.equal(messages.length, 1);
  const message = messages[0];
  assert.ok(message.kind === "text");
  assert.equal(message.role, "user");
  assert.equal(message.attachments?.length, 1);
  assert.equal(message.attachments?.[0]?.kind, "image");
});

pass("toUiMessages: texto + referencia", () => {
  const text = "Lee esto" + attachmentRefLine(["/tmp/log.txt"]);
  const messages = toUiMessages([{ id: "m2", type: "user", text, files: [`file:///tmp/log.txt`] }]);
  const message = messages[0];
  assert.ok(message.kind === "text");
  assert.equal(message.text, text);
  assert.equal(splitRefLine(message.text).body, "Lee esto");
  assert.equal(message.attachments?.[0]?.kind, "file");
  assert.equal(message.attachments?.[0]?.path, "/tmp/log.txt");
});

const failed = results.filter((line) => line.startsWith("FAIL"));
for (const line of results) console.log(line);
console.log(`\n${results.length - failed.length} PASS · ${failed.length} FAIL`);
if (failed.length) process.exit(1);
