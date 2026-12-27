export const CARDPAX_LOGO_URL = '/assets/aistudio/IMG_9089_17de5f83.PNG';

interface BrandLogoProps {
  /** Visual size preset */
  size?: 'xs' | 'sm' | 'header' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandLogoProps['size']>, string> = {
  xs: 'w-9 h-7',
  sm: 'w-12 h-9',
  header: 'w-10 h-8 sm:w-14 sm:h-10',
  md: 'w-14 h-10 sm:w-16 sm:h-11',
  lg: 'w-20 h-14 sm:w-24 sm:h-16',
};

/**
 * Displays the official CardPax LLC logo mark with tight framing around the artwork
 * and crisp visibility across both light and dark PaxMaster themes.
 */
export default function BrandLogo({ size = 'md', className = '' }: BrandLogoProps) {
  return (
    <span
      className={`relative inline-flex items-center justify-center overflow-hidden shrink-0 select-none ${SIZE_CLASSES[size]} ${className}`}
    >
      <img
        src={CARDPAX_LOGO_URL}
        alt="CardPax LLC"
        decoding="async"
        className="w-[152%] h-[152%] max-w-none object-contain -translate-x-[1.5%] translate-y-[5.5%] drop-shadow-[0_1px_2px_rgba(0,0,0,0.18)]"
      />
    </span>
  );
}
