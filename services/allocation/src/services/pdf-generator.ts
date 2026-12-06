export interface AdmitCardPdfInput {
  candidateId: string;
  centreCode: string;
  shiftNumber: number;
  seatNumber: number;
  version: number;
  photoKey: string;
  qrToken: string;
}

function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Generates a valid single-page PDF 1.4 document containing candidate admit card metadata
 * and signed QR token without external native dependencies.
 */
export function generateAdmitCardPdf(input: AdmitCardPdfInput): Buffer {
  const lines = [
    'ParikshaHub - Saptagiri State Recruitment Board',
    `Admit Card (Version ${input.version})`,
    `Candidate: ${input.candidateId}`,
    `Centre: ${input.centreCode} | Shift: ${input.shiftNumber} | Seat: ${input.seatNumber}`,
    `Photo Ref: ${input.photoKey}`,
    `QR Token: ${input.qrToken}`,
  ];

  const textOps = lines
    .map((line, idx) => `BT /F1 11 Tf 50 ${740 - idx * 22} Td (${escapePdfText(line)}) Tj ET`)
    .join('\n');

  const objects: string[] = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(textOps, 'utf8')} >> stream\n${textOps}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj + '\n';
  }

  const xrefOffset = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(body, 'utf8');
}
