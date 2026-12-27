import QRCode from 'qrcode';

export interface QrMatrixSvg {
  pathData: string;
  viewBoxSize: number;
}

/**
 * Generates a crisp, synchronous vector SVG path for a QR code.
 * Uses error correction level M and a 2-module quiet zone so tiny sleeve labels
 * scan reliably on phone cameras and 2D barcode readers.
 */
export function buildQrSvgPath(value: string, quietZone = 2): QrMatrixSvg {
  const safeValue = value.trim() || 'CARDPAX';
  const qr = QRCode.create(safeValue, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const segments: string[] = [];

  for (let row = 0; row < size; row++) {
    let runStart = -1;
    for (let col = 0; col <= size; col++) {
      const isDark = col < size ? Boolean(qr.modules.get(row, col)) : false;
      if (isDark && runStart === -1) {
        runStart = col;
      } else if (!isDark && runStart !== -1) {
        const runLen = col - runStart;
        segments.push(`M${runStart + quietZone} ${row + quietZone}h${runLen}v1h-${runLen}z`);
        runStart = -1;
      }
    }
  }

  return {
    pathData: segments.join(''),
    viewBoxSize: size + quietZone * 2,
  };
}
