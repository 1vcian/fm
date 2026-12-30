import { useMemo } from 'react';

/** How many flakes fall at once. */
const FLAKES = 36;

/** Falling snow over its parent (which must be positioned and clip it). Hidden for people who ask for less motion. */
export function Snowfall() {
    const flakes = useMemo(() => Array.from({ length: FLAKES }, () => {
        const size = 2 + Math.random() * 4;
        const seconds = 7 + Math.random() * 8;
        return {
            left: `${Math.random() * 100}%`,
            width: size,
            height: size,
            opacity: 0.35 + Math.random() * 0.5,
            animationDuration: `${seconds}s`,
            // Negative: the snow is already falling when the popup opens.
            animationDelay: `${-Math.random() * seconds}s`,
            '--snow-drift': `${Math.round(Math.random() * 60 - 30)}px`,
        } as React.CSSProperties;
    }), []);
    return (
        <div aria-hidden className="absolute inset-0 overflow-hidden pointer-events-none motion-reduce:hidden">
            {flakes.map((style, i) => <span key={i} className="snowflake" style={style} />)}
        </div>
    );
}
