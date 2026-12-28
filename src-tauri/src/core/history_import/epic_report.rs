//! The PDF Epic answers with when a player asks for their Rocket League data.
//!
//! It only has totals of the whole account, one "label, value" after another.

use chrono::NaiveDate;
use lopdf::Document;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpicTotals {
    pub matches: u32,
    pub first_match: NaiveDate,
    pub last_match: Option<NaiveDate>,
    pub days_played: Option<u32>,
    pub ranked: Option<u32>,
    pub duel: Option<u32>,
    pub doubles: Option<u32>,
    pub standard: Option<u32>,
    pub solo_standard: Option<u32>,
    pub premium_passes: Option<u32>,
    pub trades: Option<u32>,
    pub crates_opened: Option<u32>,
    pub items: Option<u32>,
    pub items_ever: Option<u32>,
    /// Day Epic took the numbers.
    pub updated: Option<NaiveDate>,
}

/// Totals of the report, or `None` when the file is something else.
pub fn read(pdf: &[u8]) -> Option<EpicTotals> {
    let document = Document::load_mem(pdf).ok()?;
    let pages: Vec<u32> = document.get_pages().into_keys().collect();
    parse(&document.extract_text(&pages).ok()?)
}

fn parse(text: &str) -> Option<EpicTotals> {
    // Every word comes on a line of its own.
    let words: Vec<&str> = text.split_whitespace().collect();
    let number = |label| value(&words, label)?.replace(',', "").parse().ok();
    let date = |label| NaiveDate::parse_from_str(value(&words, label)?, "%m/%d/%Y").ok();

    Some(EpicTotals {
        matches: number("Total Matches Played")?,
        first_match: date("First Match Played Date")?,
        last_match: date("Most Recent Match Played Date"),
        days_played: number("Total Unique Days Playing Matches"),
        ranked: number("Total Ranked Matches Played Long Term"),
        duel: number("Solo Duel Matches Played Long Term"),
        doubles: number("Doubles Matches Played Long Term"),
        standard: number("Standard Matches Played Long Term"),
        solo_standard: number("Solo Standard Matches Played Long Term"),
        premium_passes: number("Total # Of Premium Conversions"),
        trades: number("Total # Of Player To Player Trades"),
        crates_opened: number("Total # Of Container Unlocks"),
        items: number("Total # Of Products User Currently Has In Inventory"),
        items_ever: number("Total # Of Products User Has Had In Inventory"),
        updated: date("Player Metadata Update Date"),
    })
}

/// The word after `label`.
fn value<'a>(words: &[&'a str], label: &str) -> Option<&'a str> {
    let label: Vec<&str> = label.split(' ').collect();
    let at = (0..words.len()).find(|&at| {
        words[at..].starts_with(&label)
            // "Solo Standard" ends like "Standard".
            && (at == 0 || words[at - 1] != "Solo")
    })?;
    words.get(at + label.len()).copied()
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Object, Stream};

    const REPORT: &str = "Account Origin Platform Steam Creation Date 03/02/2017 03:18 PM \
        Match Activity Total Matches Played 5,120 Total Unique Days Playing Matches 640 \
        First Match Played Date 03/04/2017 12:00 AM \
        Most Recent Match Played Date 12/20/2026 12:00 AM Days Until First Match Played 2 \
        Last Event Crate Purchase Date — Total # Of Player To Player Trades 12 \
        Total # Of Products User Has Had In Inventory 900 \
        Total # Of Products User Currently Has In Inventory 400 \
        Solo Duel Matches Played Long Term 50 Doubles Matches Played This Season 7 \
        Doubles Matches Played Long Term 2000 Solo Standard Matches Played Long Term 15 \
        Standard Matches Played Long Term 900 Total Ranked Matches Played Long Term 3100 \
        Total # Of Premium Conversions — Player Metadata Update Date 12/23/2026 08:00 AM";

    fn day(year: i32, month: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(year, month, day).unwrap()
    }

    fn pdf(text: &str) -> Vec<u8> {
        let mut document = Document::with_version("1.4");
        let pages = document.new_object_id();
        let font = document.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        });
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 12.into()]),
                Operation::new("Tj", vec![Object::string_literal(text)]),
                Operation::new("ET", vec![]),
            ],
        };
        let content = document.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page = document.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages, "Contents" => content,
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
        });
        document.objects.insert(
            pages,
            dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }.into(),
        );
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
        document.trailer.set("Root", catalog);
        let mut bytes = Vec::new();
        document.save_to(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn reads_the_totals() {
        let totals = parse(REPORT).unwrap();
        assert_eq!(
            totals,
            EpicTotals {
                matches: 5120,
                first_match: day(2017, 3, 4),
                last_match: Some(day(2026, 12, 20)),
                days_played: Some(640),
                ranked: Some(3100),
                duel: Some(50),
                doubles: Some(2000),
                standard: Some(900),
                solo_standard: Some(15),
                premium_passes: None,
                trades: Some(12),
                crates_opened: None,
                items: Some(400),
                items_ever: Some(900),
                updated: Some(day(2026, 12, 23)),
            }
        );
    }

    #[test]
    fn reads_them_from_a_pdf() {
        let totals = read(&pdf(&REPORT.replace('—', "-"))).unwrap();
        assert_eq!(totals.matches, 5120);
        assert_eq!(totals.standard, Some(900));
    }

    #[test]
    fn other_files_are_not_a_report() {
        assert_eq!(read(b"not a pdf"), None);
        assert_eq!(read(&pdf("Total Matches Played soon")), None);
    }
}
