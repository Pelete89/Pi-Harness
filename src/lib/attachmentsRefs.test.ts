import { describe, expect, it } from "vitest";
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
} from "./attachmentsRefs";
import type { UiAttachment } from "../types";

describe("attachmentRefLine / splitRefLine", () => {
  it("sin paths → cadena vacía", () => {
    expect(attachmentRefLine([])).toBe("");
  });

  it("una línea de referencia por fichero, con prefijo", () => {
    expect(attachmentRefLine(["/a.txt", "/b.txt"])).toBe(
      "\n\nArchivo adjunto: /a.txt\nArchivo adjunto: /b.txt",
    );
  });

  it("splitRefLine separa el cuerpo de las referencias", () => {
    expect(splitRefLine("cuerpo\nArchivo adjunto: /a.txt\nmás")).toEqual({
      body: "cuerpo\nmás",
      paths: ["/a.txt"],
    });
  });

  it("splitRefLine sin referencias → cuerpo intacto", () => {
    expect(splitRefLine("solo cuerpo")).toEqual({ body: "solo cuerpo", paths: [] });
  });

  it("round-trip: refLine + splitRefLine conserva los paths", () => {
    const ref = attachmentRefLine(["/x.yml"]);
    expect(splitRefLine(`hola${ref}`).paths).toEqual(["/x.yml"]);
  });
});

describe("nameFromPath", () => {
  it("ruta unix", () => {
    expect(nameFromPath("/home/user/docs/x.ts")).toBe("x.ts");
  });

  it("ruta windows", () => {
    expect(nameFromPath("C:\\Users\\user\\x.ts")).toBe("x.ts");
  });

  it("barra final se ignora", () => {
    expect(nameFromPath("/home/user/")).toBe("user");
  });
});

describe("classify", () => {
  it("image/… → image; el resto → file", () => {
    expect(classify("image/png")).toBe("image");
    expect(classify("image/jpeg")).toBe("image");
    expect(classify("text/plain")).toBe("file");
    expect(classify("application/json")).toBe("file");
  });
});

describe("dataUrlBytes / base64Of", () => {
  it("dataUrlBytes: 4 caracteres base64 → 3 bytes", () => {
    expect(dataUrlBytes("data:image/png;base64,AAAA")).toBe(3);
  });

  it("dataUrlBytes sin coma → longitud del texto", () => {
    expect(dataUrlBytes("sincoma")).toBe("sincoma".length);
  });

  it("base64Of devuelve la parte tras la coma", () => {
    expect(base64Of("data:image/png;base64,QUJD")).toBe("QUJD");
  });

  it("base64Of sin coma → el texto entero", () => {
    expect(base64Of("QUJD")).toBe("QUJD");
  });
});

describe("fmtSize", () => {
  it("bytes, KB y MB con el formato de los chips", () => {
    expect(fmtSize(512)).toBe("512 B");
    expect(fmtSize(1024)).toBe("1.0 KB");
    expect(fmtSize(1536)).toBe("1.5 KB");
    expect(fmtSize(10 * 1024)).toBe("10 KB");
    expect(fmtSize(1024 * 1024)).toBe("1.0 MB");
    expect(fmtSize(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });

  it("cero o negativo → 0 B", () => {
    expect(fmtSize(0)).toBe("0 B");
    expect(fmtSize(-5)).toBe("0 B");
  });
});

describe("markerText / filesToOc (D-A8)", () => {
  const img: UiAttachment = {
    kind: "image",
    name: "a.png",
    mime: "image/png",
    dataUrl: "data:image/png;base64,AAAA",
  };
  const file: UiAttachment = { kind: "file", name: "b.txt", path: "/docs/b.txt", size: 10 };

  it("una imagen → marcador singular", () => {
    expect(markerText([img])).toBe("[imagen adjunta]");
  });

  it("varias imágenes → marcador plural", () => {
    expect(markerText([img, img])).toBe("[2 imágenes adjuntas]");
  });

  it("fichero → [fichero adjunto: nombre]", () => {
    expect(markerText([file])).toBe("[fichero adjunto: b.txt]");
  });

  it("fichero sin nombre usa el basename de la ruta", () => {
    expect(markerText([{ kind: "file", name: "", path: "/docs/c.txt", size: 1 }])).toBe(
      "[fichero adjunto: c.txt]",
    );
  });

  it("filesToOc: imagen → dataUrl; fichero → file://", () => {
    expect(filesToOc([img, file])).toEqual([
      { uri: "data:image/png;base64,AAAA", name: "a.png" },
      { uri: "file:///docs/b.txt", name: "b.txt" },
    ]);
  });
});
