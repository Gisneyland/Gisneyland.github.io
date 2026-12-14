(function (root) {
  // Minimal single-page PDF that embeds one JPEG; text is rasterised by the caller so CJK needs no fonts.
  function build(jpeg, pixelWidth, pixelHeight, pageWidth, pageHeight) {
    const encoder = new TextEncoder();
    const parts = [];
    const offsets = [];
    let length = 0;
    const push = chunk => {
      const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
      parts.push(bytes);
      length += bytes.length;
    };
    const object = (number, body) => {
      offsets[number] = length;
      push(`${number} 0 obj\n`);
      body.forEach(push);
      push('\nendobj\n');
    };
    const content = `q ${pageWidth} 0 0 ${pageHeight} 0 0 cm /Im0 Do Q`;
    push('%PDF-1.4\n');
    object(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
    object(2, ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>']);
    object(3, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`]);
    object(4, [`<< /Type /XObject /Subtype /Image /Width ${pixelWidth} /Height ${pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream']);
    object(5, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    const xref = length;
    push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map(n => `${String(offsets[n]).padStart(10, '0')} 00000 n \n`).join('')}`);
    push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
    const result = new Uint8Array(length);
    let position = 0;
    parts.forEach(bytes => { result.set(bytes, position); position += bytes.length; });
    return result;
  }

  root.HealthPdf = Object.freeze({ build });
})(window);
