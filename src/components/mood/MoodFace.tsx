import { isMoodKey, MOOD_COLORS, type MoodKey } from "@/lib/moods";

const INK = "#1b1e29";

const FEATURES: Record<MoodKey, React.ReactNode> = {
  very_happy: (
    <>
      <path d="M11.5 20.5c1.4-3.6 6.2-3.6 7.6 0M28.9 20.5c1.4-3.6 6.2-3.6 7.6 0" />
      <path d="M12.5 27h23c0 7-5 11.5-11.5 11.500S12.5 34 12.5 27Z" fill={INK} />
      <path d="M18.5 35.600c1.5-2.3 9.5-2.3 11 0-1.6 1.3-3.4 1.9-5.5 1.900s-3.9-.6-5.5-1.900Z" fill="#ff7b86" stroke="none" />
    </>
  ),
  happy: (
    <>
      <path d="M16 17.500v3.500M32 17.500v3.5" strokeWidth={4.2} />
      <path d="M14 28.500c3.2 7.3 16.8 7.3 20 0" />
    </>
  ),
  neutral: (
    <>
      <path d="M16 18v3.200M32 18v3.2" strokeWidth={4.2} />
      <path d="M16 32h16" />
    </>
  ),
  angry: (
    <>
      <path d="M11.5 16.5 19 19M36.5 16.5 29 19" />
      <path d="M16.5 22.500v2M31.5 22.500v2" strokeWidth={4.2} />
      <path d="M15.5 35c3.4-5.3 13.6-5.3 17 0" />
    </>
  ),
  very_angry: (
    <>
      <path d="M10.5 14 20 19.500M37.5 14 28 19.5" strokeWidth={3.8} />
      <path d="M16 22.500v2M32 22.500v2" strokeWidth={4.2} />
      <path d="M13.5 30.500h21v6.500h-21Z" fill="#fff" strokeLinejoin="round" />
      <path d="M20.5 31v6M27.5 31v6" strokeWidth={2} />
    </>
  ),
};

interface MoodFaceProps {
  mood: string | null | undefined;
  size?: number;
  className?: string;
  /** Spoken name; without it the face is decoration next to its label. */
  label?: string;
}

/** The five faces. Anything unrated is a dashed ring, never a neutral face. */
export function MoodFace({ mood, size = 24, className, label }: MoodFaceProps) {
  const known = isMoodKey(mood);
  return (
    <svg
      viewBox="0 0 48 48"
      width={size}
      height={size}
      className={className}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-mood={known ? mood : "unrated"}
    >
      {known ? (
        <>
          <circle cx="24" cy="24" r="22" fill={MOOD_COLORS[mood]} />
          <g fill="none" stroke={INK} strokeWidth={3.2} strokeLinecap="round">
            {FEATURES[mood]}
          </g>
        </>
      ) : (
        <circle
          cx="24"
          cy="24"
          r="19"
          fill="none"
          stroke="currentColor"
          strokeWidth={4}
          strokeDasharray="7 7.9"
          opacity={0.5}
        />
      )}
    </svg>
  );
}
