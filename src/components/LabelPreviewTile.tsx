import { useMemo } from 'react';
import type { CardRecord } from '../types/catalog';
import { buildLabelTextLines, encodeCode128B } from '../utils/labelExporters';
import type { LabelTemplateConfig } from '../utils/labelTemplates';
import { buildQrSvgPath } from '../utils/qrCode';

interface LabelPreviewTileProps {
  card: CardRecord;
  config: LabelTemplateConfig;
  /** Optional screen zoom multiplier for the Designer preview (never affects print). */
  zoom?: number;
  /** True when rendered in the @media print container. */
  isPrintTile?: boolean;
}

function QrVector({
  value,
  fill,
  sizeIn,
}: {
  value: string;
  fill: string;
  sizeIn: number;
}) {
  const { pathData, viewBoxSize } = useMemo(() => buildQrSvgPath(value, 1), [value]);
  return (
    <svg
      viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
      shapeRendering="crispEdges"
      style={{ width: `${sizeIn}in`, height: `${sizeIn}in` }}
      className="block shrink-0 bg-white"
      role="img"
      aria-label={`QR code for ${value}`}
    >
      <rect width={viewBoxSize} height={viewBoxSize} fill="#FFFFFF" />
      <path d={pathData} fill={fill} className="print:fill-black" />
    </svg>
  );
}

function Code128Vector({
  value,
  fill,
  heightIn,
}: {
  value: string;
  fill: string;
  heightIn: number;
}) {
  const encoded = useMemo(() => encodeCode128B(value), [value]);
  return (
    <svg
      viewBox={`0 0 ${encoded.totalModules} 24`}
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      style={{ width: '100%', height: `${heightIn}in` }}
      className="block shrink-0 bg-white"
      role="img"
      aria-label={`Code 128 barcode for ${value}`}
    >
      <rect width={encoded.totalModules} height={24} fill="#FFFFFF" />
      {encoded.bars.map((bar, i) => (
        <rect
          key={i}
          x={bar.x}
          y={0}
          width={bar.w}
          height={24}
          fill={fill}
          className="print:fill-black"
        />
      ))}
    </svg>
  );
}

export default function LabelPreviewTile({
  card,
  config,
  zoom = 1,
  isPrintTile = false,
}: LabelPreviewTileProps) {
  const lines = useMemo(() => buildLabelTextLines(card, config), [card, config]);
  const isBrand = config.colorStyle === 'brand_navy';
  const primaryColor = isBrand ? '#14213D' : '#000000';
  const mutedColor = isBrand ? '#51607A' : '#262626';
  const accentColor = isBrand ? '#E04F26' : '#000000';

  const padIn = Math.min(0.06, Math.max(0.03, Math.min(config.widthIn, config.heightIn) * 0.06));
  const scaleMult =
    config.fontScale === 'large' ? 1.15 : config.fontScale === 'compact' ? 0.86 : 1;
  const heightScale = Math.min(1.5, Math.max(0.68, config.heightIn / 0.78)) * scaleMult;

  const hasCode = config.barcodeType !== 'none';
  const isCodeBottom = hasCode && (config.codePosition === 'bottom' || config.barcodeType === 'code128');
  const isCodeLeft = hasCode && !isCodeBottom && config.codePosition === 'left';

  const qrSideIn = isCodeBottom
    ? Math.min(config.heightIn * 0.34, config.widthIn - padIn * 2)
    : Math.min(config.heightIn - padIn * 2, config.widthIn * 0.38);
  const code128HeightIn = Math.min(config.heightIn * 0.32, Math.max(0.16, config.heightIn * 0.25));

  const borderClass =
    config.borderStyle === 'rounded'
      ? 'border border-[#14213D]/35 print:border-black/50 rounded-[4px]'
      : config.borderStyle === 'hairline'
      ? 'border border-[#14213D]/30 print:border-black/45'
      : config.mediaType === 'sheet' && config.sheet.showCutGuides
      ? 'border border-dashed border-[#14213D]/20 print:border-black/20'
      : 'border border-[#14213D]/15 print:border-transparent';

  const setAndVariant = [lines.setLine, lines.variantText].filter(Boolean).join(' · ');
  const bottomMeta = [lines.idText, lines.placementText, lines.footerText]
    .filter(Boolean)
    .join(' · ');

  const tileContent = (
    <div
      style={{
        width: `${config.widthIn}in`,
        height: `${config.heightIn}in`,
        padding: `${padIn}in`,
      }}
      className={`bg-white overflow-hidden box-border flex ${
        isCodeBottom ? 'flex-col justify-between' : isCodeLeft ? 'flex-row-reverse items-center' : 'flex-row items-center'
      } gap-[0.04in] ${borderClass} ${
        isPrintTile && config.mediaType === 'roll' ? 'print:[page-break-after:always]' : ''
      } break-inside-avoid`}
    >
      {/* Text Block */}
      <div className="min-w-0 flex-1 flex flex-col justify-center gap-[1.5px] leading-none overflow-hidden">
        {lines.brandHeader && (
          <div
            style={{ fontSize: `${Math.max(5.5, 6 * heightScale)}pt`, color: accentColor }}
            className="font-display font-bold uppercase tracking-wider truncate leading-none print:text-black"
          >
            {lines.brandHeader}
          </div>
        )}

        {(lines.priceText || lines.conditionText || lines.marketText) && (
          <div className="flex items-baseline justify-between gap-1 min-w-0">
            <div className="flex items-baseline gap-1 min-w-0">
              {lines.priceText && (
                <span
                  style={{ fontSize: `${Math.max(7.5, 11 * heightScale)}pt`, color: primaryColor }}
                  className="font-mono font-extrabold tabular-nums leading-none shrink-0 print:text-black"
                >
                  {lines.priceText}
                </span>
              )}
              {lines.conditionText && (
                <span
                  style={{ fontSize: `${Math.max(5.8, 7.2 * heightScale)}pt`, color: mutedColor }}
                  className="font-mono font-bold leading-none truncate print:text-black/80"
                >
                  {lines.conditionText}
                </span>
              )}
            </div>
            {lines.marketText && config.widthIn >= 1.9 && (
              <span
                style={{ fontSize: `${Math.max(5.2, 6 * heightScale)}pt`, color: mutedColor }}
                className="font-mono tabular-nums leading-none shrink-0 print:text-black/75"
              >
                {lines.marketText}
              </span>
            )}
          </div>
        )}

        {lines.nameText && (
          <div
            style={{ fontSize: `${Math.max(6.2, 8 * heightScale)}pt`, color: primaryColor }}
            className="font-display font-bold truncate leading-tight print:text-black"
          >
            {lines.nameText}
          </div>
        )}

        {setAndVariant && (
          <div
            style={{ fontSize: `${Math.max(5.4, 6.4 * heightScale)}pt`, color: mutedColor }}
            className="truncate leading-tight print:text-black/75"
          >
            {setAndVariant}
          </div>
        )}

        {bottomMeta && (
          <div
            style={{ fontSize: `${Math.max(5.6, 6.8 * heightScale)}pt`, color: primaryColor }}
            className="font-mono font-bold tracking-tight truncate leading-none print:text-black"
          >
            {bottomMeta}
          </div>
        )}
      </div>

      {/* Scannable Code Block */}
      {hasCode && (
        <div
          className={`shrink-0 flex items-center justify-center ${
            isCodeBottom ? 'w-full' : ''
          }`}
        >
          {config.barcodeType === 'qr' ? (
            <QrVector value={card.id} fill={primaryColor} sizeIn={qrSideIn} />
          ) : (
            <Code128Vector value={card.id} fill={primaryColor} heightIn={code128HeightIn} />
          )}
        </div>
      )}
    </div>
  );

  if (zoom === 1) return tileContent;

  return (
    <div
      style={{
        width: `calc(${config.widthIn}in * ${zoom})`,
        height: `calc(${config.heightIn}in * ${zoom})`,
      }}
      className="relative shrink-0"
    >
      <div
        style={{
          transform: `scale(${zoom})`,
          transformOrigin: 'top left',
        }}
      >
        {tileContent}
      </div>
    </div>
  );
}
