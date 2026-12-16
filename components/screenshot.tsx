import type { CSSProperties } from 'react';
import { ArrowUpRight } from 'lucide-react';

export interface ScreenshotProps {
  src: string;
  alt: string;
  width: number;
  height: number;
  kind: 'crop' | 'full';
  caption?: string;
}

/**
 * Renders a 2x-captured guide screenshot at half its pixel width (capped at the
 * column width so it never overflows on narrow screens and never upscales).
 */
export function Screenshot({
  src,
  alt,
  width,
  height,
  kind,
  caption,
}: ScreenshotProps) {
  const frameStyle = {
    '--cq-shot-w': `${width / 2}px`,
  } as CSSProperties;

  return (
    <figure className={`cq-shot cq-shot-${kind} not-prose`} data-kind={kind}>
      <a
        className="cq-shot-frame"
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        style={frameStyle}
      >
        <img
          className="cq-shot-img"
          src={src}
          alt={alt}
          width={width}
          height={height}
          loading="lazy"
          decoding="async"
        />
        <span className="sr-only"> (opens full-size image in a new tab)</span>
      </a>
      <div className="cq-shot-meta">
        {caption ? (
          <figcaption className="cq-shot-caption">{caption}</figcaption>
        ) : null}
        <a
          className="cq-shot-open"
          href={src}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span>Open full size</span>
          <ArrowUpRight size={13} strokeWidth={2.2} aria-hidden="true" />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>
    </figure>
  );
}
