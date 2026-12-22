import { useTranslation } from "react-i18next";
import { MoodFace } from "@/components/mood/MoodFace";
import { moodLabelKey } from "@/lib/moods";

export function MoodGlyph({ mood }: { mood?: string | null }) {
  const { t } = useTranslation("mood");
  if (!mood) return null;
  const label = t(moodLabelKey(mood));
  return (
    <span title={label}>
      <MoodFace mood={mood} size={15} label={label} />
    </span>
  );
}
