import React, { useId } from 'react';
import { createGlyphComponent } from '@mongodb-js/compass-components';

type CircleGlyphProps = { size?: number };

/**
 * A connection color: a solid circle with no outline. For "no color", use
 * `NoColorCircleGlyph`.
 */
export const ColorCircleGlyph = createGlyphComponent(
  'ColorCircle',
  ({
    hexColor,
    ...props
  }: { hexColor?: string } & React.SVGProps<SVGSVGElement>) => (
    <svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" {...props}>
      <circle cx="8" cy="8" r="8" fill={hexColor} />
    </svg>
  )
) as React.FunctionComponent<CircleGlyphProps & { hexColor?: string }>;

/** The "no color" option: an outlined empty circle with a red slash. */
export const NoColorCircleGlyph = createGlyphComponent(
  'NoColorCircle',
  (props: React.SVGProps<SVGSVGElement>) => {
    const clipId = useId();
    return (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        {...props}
      >
        <g clipPath={`url(#${clipId})`}>
          <line
            opacity="0.5"
            x1="16.3536"
            y1="-0.146447"
            x2="0.353554"
            y2="15.8536"
            stroke="#DB3030"
          />
        </g>
        <circle cx="8" cy="8" r="7.5" stroke="#889397" />
        <defs>
          <clipPath id={clipId}>
            <circle cx="8" cy="8" r="8" />
          </clipPath>
        </defs>
      </svg>
    );
  }
) as React.FunctionComponent<CircleGlyphProps>;
