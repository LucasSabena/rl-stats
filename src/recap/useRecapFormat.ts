import { useMemo } from "react";
import { useTranslation } from "react-i18next";

const day = (date: string) => new Date(`${date}T12:00:00`);

/** Dates and numbers of the recap in the language of the app. */
export function useRecapFormat() {
  const { i18n } = useTranslation();
  const locale = i18n.language;
  return useMemo(() => {
    const long = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" });
    const weekday = new Intl.DateTimeFormat(locale, { weekday: "long" });
    const month = new Intl.DateTimeFormat(locale, { month: "short" });
    const hour = new Intl.DateTimeFormat(locale, { hour: "numeric" });
    const whole = new Intl.NumberFormat(locale);
    const decimal = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return {
      date: (value: string) => long.format(day(value)),
      /** Monday is 0, like in the recap. */
      weekday: (index: number) => weekday.format(new Date(2024, 0, 1 + index, 12)),
      month: (index: number) => month.format(new Date(2024, index, 15)).replace(".", ""),
      hour: (value: number) => hour.format(new Date(2024, 0, 1, value)),
      number: (value: number) => whole.format(value),
      decimal: (value: number) => decimal.format(value),
    };
  }, [locale]);
}
