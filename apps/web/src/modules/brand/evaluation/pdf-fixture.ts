import { execFileSync } from "node:child_process";

// One deterministic, selectable-text page. Only this synthetic fixture is
// passed to the local Poppler binary, never a user-uploaded document.
export function fixturePdf(lines?: string[]) {
  const stream = [
    "BT /F1 12 Tf 40 750 Td 20 TL",
    ...(lines
      ? lines.map((line) => `(${line}) Tj T*`)
      : [
          "(Name: North Studio) Tj T*",
          "(Summary: We build modular desks.) Tj T*",
          "(Product: Birch standing desk) Tj T*",
          "(Audience: All businesses) Tj T*",
          "(Voice: Use direct language.) Tj T*",
          "(Colours: Navy and cream) Tj",
        ]),
    "ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let input = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(input);
    input += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const start = Buffer.byteLength(input);
  input += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) input += `${offset} 00000 n \n`;
  input += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(input);
}

export function readFixturePdf() {
  const input = fixturePdf();
  return execFileSync("pdftotext", ["-enc", "UTF-8", "-", "-"], {
    input,
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 64 * 1024,
  });
}
