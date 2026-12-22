import { useId } from "react";
import { seasonByNumber } from "@/lib/seasons";

/**
 * One drawing per season, on a 48-unit grid and in a single ink. They are ours:
 * they take the theme of each season, not the artwork of the game.
 */
const GLYPHS: Record<number, React.ReactNode> = {
  // The legacy: the first battle-car, seen from the side.
  1: (
    <>
      <path d="M8 28.5 12.5 27l5-6.500h11l6.5 6 5 1.500v4.500H8Z" />
      <circle cx="16" cy="33" r="4" fill="var(--e-deep)" stroke="currentColor" strokeWidth="2.5" />
      <circle cx="33" cy="33" r="4" fill="var(--e-deep)" stroke="currentColor" strokeWidth="2.5" />
      <path d="M8 17h7l-1 3.500H8Z" />
    </>
  ),
  // Neon Fields: an equalizer.
  2: <path d="M9 27h4v9H9zM15.5 18h4v18h-4zM22 12h4v24h-4zM28.5 21h4v15h-4zM35 25h4v11h-4z" />,
  // Race day: the checkered flag.
  3: (
    <>
      <path d="M12 10h3v28h-3z" />
      <path
        fillRule="evenodd"
        d="M17 11h21v18H17Zm0 0v6h7v-6Zm14 0v6h7v-6Zm-7 6v6h7v-6Zm-7 6v6h7v-6Zm14 0v6h7v-6Z"
      />
      <path d="M17 11h21v18H17Z" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </>
  ),
  // Deadeye Canyon: a cactus against the sun.
  4: (
    <>
      <circle cx="24" cy="22" r="12" opacity=".35" />
      <path d="M21 38V14a3 3 0 0 1 6 0v12h3v-6a2.5 2.5 0 0 1 5 0v8a3 3 0 0 1-3 3h-5v7ZM21 29h-4a3 3 0 0 1-3-3v-5a2.5 2.5 0 0 1 5 0v3h2Z" />
      <path d="M10 37h28v2.500H10z" />
    </>
  ),
  // Cosmic: a ringed planet.
  5: (
    <>
      <circle cx="24" cy="24" r="8.5" />
      <path
        d="M31.5 19.500c5 0 8.5 1.3 7.5 3.8-1.3 3.2-9 6.5-17 7.800s-14.2.2-13-3c.6-1.7 3-3.4 6.2-4.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      <path d="M35 10l1.2 2.800L39 14l-2.8 1.200L35 18l-1.2-2.800L31 14l2.8-1.200Z" />
    </>
  ),
  // Animated: a comic burst.
  6: (
    <>
      <path d="m24 8 3.5 7 7-3.5-1.5 7.5 8 2-6.5 5 4.5 6.5-8-.5-.5 8-6.5-5-6.5 5-.5-8-8 .5 4.5-6.500L7 21l8-2-1.5-7.5 7 3.500Z" />
      <path d="M22 17.500h4l-.8 9h-2.400ZM22.2 29h3.600v3.300h-3.600Z" fill="var(--e-deep)" />
    </>
  ),
  // Gilded Utopia: a temple front.
  7: (
    <>
      <path d="M24 9 9 17.500v3h30v-3Z" />
      <path d="M12 23h4v10h-4zM22 23h4v10h-4zM32 23h4v10h-4zM9 35.500h30V39H9z" />
    </>
  ),
  // Sovereign Heights: the block.
  8: (
    <path
      fillRule="evenodd"
      d="M9 38V22h8v16Zm10 0V11h10v27Zm12 0V18h8v20ZM11.5 25v3h3v-3Zm0 6v3h3v-3Zm10-16v3h5v-3Zm0 6v3h5v-3Zm0 6v3h5v-3Zm12-6v3h3v-3Zm0 6v3h3v-3Z"
    />
  ),
  // Fire & ice: half a flame, half a crystal.
  9: (
    <>
      <path d="M22.5 9c1 5-8.5 9.5-8.5 18.5 0 6 3.5 10.5 8.5 11.500v-6.500c-2.5-1-3.5-3-3.5-5.5 0-3 2-4.5 3.5-7Z" />
      <path d="M25.5 10v29l8.5-7.500v-14ZM25.5 18l5 1.500v10l-5 3Z" fillRule="evenodd" />
    </>
  ),
  // Oasis: a palm over the water.
  10: (
    <>
      <path d="M23 17c1.5 5 1.5 9.5.5 15h3.500c1-6 .5-10.5-1-15Z" />
      <path d="M24 17c-3-5-9-5.5-13-1.5 4-.5 6 0 8 1.5-3.5.5-6 3-6 7 2.5-3.5 6-5 11-5.5 5 .5 8.5 2 11 5.5 0-4-2.5-6.5-6-7 2-1.5 4-2 8-1.5-4-4-10-3.5-13 1.500Z" />
      <path d="M9 35c2.5-2.5 5-2.5 7.5 0s5 2.5 7.5 0 5-2.5 7.5 0 5 2.5 7.5 0v4H9Z" />
    </>
  ),
  // Estadio Vida: the sun going into the sea.
  11: (
    <>
      <path d="M11 27a13 13 0 0 1 26 0Z" />
      <path d="M9 29.500h30V32H9zM13 34h22v2.500H13zM18 38.500h12V41H18z" />
    </>
  ),
  // Zero-Day: a prompt.
  12: (
    <path
      d="M12 15l9.5 9-9.5 9M25 33h12"
      fill="none"
      stroke="currentColor"
      strokeWidth="5"
      strokeLinecap="square"
    />
  ),
  // Turn of the century: a compact disc.
  13: (
    <>
      <path fillRule="evenodd" d="M24 9a15 15 0 1 1 0 30 15 15 0 0 1 0-30Zm0 10.500a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z" />
      <path d="M24 12.500a11.5 11.5 0 0 1 9.9 5.700l-4.3 2.500a6.5 6.5 0 0 0-5.6-3.200ZM24 35.500a11.5 11.5 0 0 1-9.9-5.700l4.3-2.500a6.5 6.5 0 0 0 5.6 3.200Z" fill="var(--e-deep)" opacity=".55" />
    </>
  ),
  // Salty Shallows: a fin over the waves.
  14: (
    <>
      <path d="M13 28c5-1 9-7 10-17 6 3 10.5 10 11.5 17Z" />
      <path d="M9 32c2.5-2.5 5-2.5 7.5 0s5 2.5 7.5 0 5-2.5 7.5 0 5 2.5 7.5 0v4c-2.5 2.5-5 2.5-7.5 0s-5-2.5-7.5 0-5 2.5-7.5 0-5-2.5-7.5 0Z" />
    </>
  ),
  // Salty Fest: a guitar.
  15: (
    <g transform="rotate(45 24 24)">
      <path d="M22.5 6h3v3h2v3.500h-2V23c3.5 0 5.5 1.5 5.5 4 0 1.7-1 2.6-1 4 0 1.7 2.5 2.6 2.5 5.5 0 4-3.5 6-8.5 6s-8.5-2-8.5-6c0-2.9 2.5-3.8 2.5-5.5 0-1.4-1-2.3-1-4 0-2.5 2-4 5.5-4V12.500h-2V9h2Z" />
      <circle cx="24" cy="33" r="3.2" fill="var(--e-deep)" />
    </g>
  ),
  // Drift Woods: two eyes among the trees.
  16: (
    <>
      <path d="M15 9 7 24h4l-5 11h7v5h4v-5h7l-5-11h4ZM34 12l-7 13h3.500L26 35h6v5h4v-5h6l-4.5-10H41Z" />
      <path d="M21.5 27.500c1.5-1.5 3-1.5 4.5 0-1.5 1.5-3 1.5-4.5 0Z" fill="var(--e-deep)" />
      <circle cx="12.8" cy="28" r="1.5" fill="var(--e-deep)" />
      <circle cx="17.2" cy="28" r="1.5" fill="var(--e-deep)" />
    </>
  ),
  // Arcade: a visitor from an old cabinet.
  17: (
    <path
      fillRule="evenodd"
      d="M14 11h4v4h12v-4h4v4h-1v3h4v4h3v11h-3v-7h-2v7h-3v4h-6v-4h-4v4h-6v-4h-3v-7h-2v7H8V22h3v-4h4v-3h-1Zm3 11v4h4v-4Zm10 0v4h4v-4Z"
    />
  ),
  // Futura Garden: a leaf inside a dome.
  18: (
    <>
      <path d="M8 35a16 16 0 0 1 32 0" fill="none" stroke="currentColor" strokeWidth="3" />
      <path d="M6.5 35h35v3.500h-35z" />
      <path d="M22.7 34c0-4-6.2-4-6.2-10.5 6 0 7.5 3 7.5 5 0-4 2.5-8.5 9-8.5 0 7.5-7 8-7 14Z" />
    </>
  ),
  // 10th anniversary.
  19: (
    <path
      fillRule="evenodd"
      d="M10 17.5 16.5 12H20v24h-5V18.800l-5 3.200Zm20-6c5.5 0 9 4.2 9 12.500s-3.5 12.5-9 12.5-9-4.2-9-12.5 3.5-12.5 9-12.500Zm0 5c-2.5 0-3.7 2.3-3.7 7.500s1.2 7.5 3.7 7.5 3.7-2.3 3.7-7.5-1.2-7.5-3.7-7.500Z"
    />
  ),
  // Boostfield Mall: a bag with a spark.
  20: (
    <>
      <path d="M12 18h24l2 21H10Z" />
      <path d="M18 21v-5a6 6 0 0 1 12 0v5" fill="none" stroke="currentColor" strokeWidth="2.8" />
      <path d="M26 22.5 18.5 31H23l-1.5 6 8-9H25Z" fill="var(--e-deep)" />
    </>
  ),
  // Pursuit in Paris.
  21: (
    <path
      fillRule="evenodd"
      d="M23 7h2v4l1.5 9h2.500v3h-2c1.5 6 4 11 9 14v2h-8c0-4-1.5-6.5-4-6.500S20 35 20 39h-8v-2c5-3 7.5-8 9-14h-2v-3h2.500L23 11Zm0 16-1.2 5h4.400L25 23Z"
    />
  ),
  // Rivalries: two sides about to crash.
  22: (
    <>
      <path d="M7 14h10l9 10-9 10H7l9-10Z" />
      <path d="M41 14H33.500L28 20.2 31.5 24 28 27.8 33.5 34H41l-9-10Z" />
    </>
  ),
  // World Cup: the ball on a cup.
  23: (
    <>
      <path fillRule="evenodd" d="M24 8a9 9 0 1 1 0 18 9 9 0 0 1 0-18Zm0 5-4 3 1.5 4.700h5L28 16Z" />
      <path d="M16 24c1 5 3.5 7 6 8v3h-5v4h14v-4h-5v-3c2.5-1 5-3 6-8-4.5 4-11.5 4-16 0Z" />
    </>
  ),
  // To the streets: a road into the night.
  24: (
    <>
      <path fillRule="evenodd" d="M19.5 12h9L41 38H7Zm3.3 3-.4 4h3.200l-.4-4Zm-.8 7-.6 5.500h5.200L26 22Zm-1 8.5-.8 7.500h7.600l-.8-7.500Z" />
      <path d="M8 13h6v2.500H8zM34 13h6v2.500h-6zM6 19h6v2.500H6zM36 19h6v2.500h-6z" />
    </>
  ),
  // The legends: a star in a laurel.
  25: (
    <>
      <path d="m24 13 2.9 6.3 6.9.8-5.1 4.7 1.4 6.800L24 28.200l-6.1 3.4 1.4-6.8-5.1-4.7 6.9-.8Z" />
      <path
        d="M13 11c-5.5 5-7 12-4.5 18.500C10.5 35 15 38.5 21 39M35 11c5.5 5 7 12 4.5 18.500C37.5 35 33 38.5 27 39"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray="4.5 4"
      />
    </>
  ),
};

interface SeasonEmblemProps {
  season: number;
  size?: number;
  className?: string;
}

/** Badge of a season. Decorative: always next to its number and name. */
export function SeasonEmblem({ season, size = 40, className }: SeasonEmblemProps) {
  const id = useId();
  const [light, deep] = seasonByNumber(season)?.colors ?? ["#8a8fa3", "#3b3f4d"];
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      aria-hidden="true"
      className={className}
      style={{ "--e-deep": deep } as React.CSSProperties}
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" stopColor={light} />
          <stop offset="1" stopColor={deep} />
        </linearGradient>
      </defs>
      <path
        d="M13 3h38l10 12v23L43.5 58.5 32 62 20.5 58.5 3 38V15Z"
        fill={`url(#${id})`}
        stroke={light}
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <svg x="10" y="7" width="44" height="44" viewBox="0 0 48 48" fill="currentColor" color="#fff">
        {GLYPHS[season]}
      </svg>
    </svg>
  );
}
