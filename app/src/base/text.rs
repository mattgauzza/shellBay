use crate::re;

/// Text from a session, made safe for a title or notification: one plain line, at most `max` characters.
pub fn clean_line(text: &str, max: usize) -> String {
    let text: String = text.chars().take(20_000).collect();
    let text = re!(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b.").replace_all(&text, "");
    let text = re!(r"[\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2060}-\u{2069}\u{feff}]").replace_all(&text, "");
    let line = text.split(|c: char| c.is_whitespace() || c.is_control()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    if line.chars().count() > max { line.chars().take(max - 1).chain(['…']).collect() } else { line }
}

pub fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{b:02x}")).collect() }
pub fn unhex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 || !text.is_ascii() { return None }
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok()).collect()
}
pub fn random(bytes: usize) -> Vec<u8> {
    let mut b = vec![0; bytes];
    getrandom::fill(&mut b).expect("Windows gave no random numbers");
    b
}
pub fn is_chat_id(id: &str) -> bool { id.len() == 36 && re!(r"(?i)^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$").is_match(id).unwrap_or(false) }

#[test]
fn a_line_is_plain_and_short() {
    assert_eq!(clean_line("\x1b[31mred\x1b[0m\n  \x1b]0;evil\x07next\u{202e}", 80), "red next");
    assert_eq!(clean_line("abcdef", 4), "abc…");
}
