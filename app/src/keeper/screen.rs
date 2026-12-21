//! A hidden copy of a session's screen, so a window can connect at any time.
use crate::base::types::Size;
use alacritty_terminal::{Term, event::{Event, EventListener}, grid::{Dimensions, Grid}, index::{Column, Line}, term::{Config, TermMode, cell::{Cell, Flags}}, vte::ansi::{Color, NamedColor, Processor, Rgb, StdSyncHandler}};
use std::{fmt::Write, sync::{Arc, Mutex}};

/// Lines kept for an agent, which has its own record of the chat, and for everything else, which has none.
pub const FEW: usize = 2000;
pub const MANY: usize = 10_000;
const TEXT: Rgb = Rgb { r: 0xe8, g: 0xee, b: 0xf2 };
const BEHIND: Rgb = Rgb { r: 0x13, g: 0x20, b: 0x2a };

/// Something a program said that is not for the screen. "Answer" goes back to the program.
#[derive(Debug, PartialEq)]
pub enum Said { Answer(String), Title(String), Notice(String) }

#[derive(Clone, Default)]
struct Ear(Arc<Mutex<Vec<Said>>>);
impl EventListener for Ear {
    fn send_event(&self, e: Event) {
        self.0.lock().unwrap().push(match e {
            Event::PtyWrite(t) => Said::Answer(t),
            Event::Title(t) => Said::Title(t),
            Event::ColorRequest(n, say) if (256..=258).contains(&n) => Said::Answer(say(if n == 257 { BEHIND } else { TEXT })),
            _ => return,
        });
    }
}
struct Dim(Size);
impl Dimensions for Dim {
    fn total_lines(&self) -> usize { self.screen_lines() }
    fn screen_lines(&self) -> usize { self.0.rows as usize }
    fn columns(&self) -> usize { self.0.cols as usize }
}

/// Finds terminal alerts (OSC 9), which the screen library does not report.
#[derive(Default)]
struct Alerts { escape: bool, text: Option<String> }
impl Alerts {
    fn look(&mut self, text: &str, out: &mut Vec<Said>) {
        if self.text.is_none() && !self.escape && !text.contains('\x1b') { return }
        for c in text.chars() {
            let was = std::mem::take(&mut self.escape);
            if c == '\x1b' { self.escape = true; if self.text.is_some() { self.done(out) } }
            else if was && c == ']' { self.text = Some(String::new()) }
            else if let Some(t) = &mut self.text { if c == '\x07' { self.done(out) } else if t.len() < 4096 { t.push(c) } }
        }
    }
    fn done(&mut self, out: &mut Vec<Said>) {
        // numbered ones are progress bars
        if let Some(t) = self.text.take().as_deref().and_then(|t| t.strip_prefix("9;")) && !t.split(';').next().is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())) { out.push(Said::Notice(t.into())) }
    }
}

pub struct Screen { term: Term<Ear>, parser: Processor<StdSyncHandler>, ear: Ear, alerts: Alerts, pub size: Size }
impl Screen {
    pub fn new(size: Size, lines: usize) -> Self {
        let ear = Ear::default();
        Self { term: Term::new(Config { scrolling_history: lines, ..Config::default() }, &Dim(size), ear.clone()), parser: Processor::new(), ear, alerts: Alerts::default(), size }
    }
    pub fn feed(&mut self, text: &str) -> Vec<Said> {
        self.parser.advance(&mut self.term, text.as_bytes());
        let mut said = std::mem::take(&mut *self.ear.0.lock().unwrap());
        self.alerts.look(text, &mut said);
        said
    }
    pub fn resize(&mut self, size: Size) { self.size = size; self.term.resize(Dim(size)) }

    /// The visible text, without history.
    pub fn visible(&mut self) -> String { self.lines(0) }
    /// Everything that is kept, as plain text.
    pub fn text(&mut self) -> String { let top = self.term.grid().history_size(); self.lines(-(top as i32)).trim_end().into() }
    fn lines(&mut self, from: i32) -> String {
        self.settle();
        let g = self.term.grid();
        (from..g.screen_lines() as i32).map(|y| {
            let row = &g[Line(y)];
            let mut t = String::new();
            for x in 0..g.columns() { let c = &row[Column(x)]; if !c.flags.intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) { t.push(c.c); t.extend(c.zerowidth().into_iter().flatten()) } }
            t.truncate(t.trim_end().len());
            t
        }).collect::<Vec<_>>().join("\n")
    }
    /// The visible rows, the cursor and the width, as the window reads its own terminal: what is drawn dim is left out of "bright".
    pub fn read(&mut self) -> serde_json::Value {
        self.settle();
        let g = self.term.grid();
        let rows = (0..g.screen_lines() as i32).map(|y| {
            let row = &g[Line(y)];
            let (mut text, mut bright) = (String::new(), String::new());
            for x in 0..g.columns() {
                let c = &row[Column(x)];
                if c.flags.intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) { continue }
                let mut t = String::from(c.c);
                t.extend(c.zerowidth().into_iter().flatten());
                if c.flags.contains(Flags::DIM) { bright.extend(std::iter::repeat_n(' ', t.chars().count())) } else { bright.push_str(&t) }
                text.push_str(&t);
            }
            serde_json::json!({ "text": text.trim_end(), "bright": bright.trim_end() })
        }).collect::<Vec<_>>();
        let at = g.cursor.point;
        serde_json::json!({ "rows": rows, "x": at.column.0, "y": at.line.0.max(0), "cols": g.columns() })
    }
    /// Programs can hold a picture back until it is complete. This shows what there is.
    fn settle(&mut self) { if self.parser.sync_bytes_count() > 0 { self.parser.stop_sync(&mut self.term) } }

    /// Text that draws this screen, with its history, on an empty terminal of the same size.
    pub fn snapshot(&mut self) -> String {
        self.settle();
        let mode = *self.term.mode();
        let mut out = String::new();
        if mode.contains(TermMode::ALT_SCREEN) {
            // switching back clears the second screen, so it is put back afterward
            let second = self.term.grid().clone();
            self.term.swap_alt();
            draw(self.term.grid(), &mut out);
            self.term.swap_alt();
            *self.term.grid_mut() = second;
            out += "\x1b[?1049h\x1b[H"; // the cursor stays where it was
        }
        draw(self.term.grid(), &mut out);
        for (m, on) in [(TermMode::APP_CURSOR, "\x1b[?1h"), (TermMode::APP_KEYPAD, "\x1b="), (TermMode::BRACKETED_PASTE, "\x1b[?2004h"), (TermMode::FOCUS_IN_OUT, "\x1b[?1004h"), (TermMode::MOUSE_REPORT_CLICK, "\x1b[?1000h"), (TermMode::MOUSE_DRAG, "\x1b[?1002h"), (TermMode::MOUSE_MOTION, "\x1b[?1003h"), (TermMode::SGR_MOUSE, "\x1b[?1006h"), (TermMode::INSERT, "\x1b[4h")] { if mode.contains(m) { out += on } }
        if !mode.contains(TermMode::SHOW_CURSOR) { out += "\x1b[?25l" }
        if !mode.contains(TermMode::LINE_WRAP) { out += "\x1b[?7l" }
        self.ear.0.lock().unwrap().clear();
        out
    }
}

fn draw(g: &Grid<Cell>, out: &mut String) {
    let (top, bottom, columns) = (-(g.history_size() as i32), g.screen_lines() as i32, g.columns());
    let blank = Cell::default();
    let mut pen = blank.clone();
    let cursor = &g.cursor;
    // lines below the last one with anything on it are left out; the cursor is placed at the end
    let last = (top..bottom).rev().find(|y| g[Line(*y)].into_iter().any(|c| !empty(c))).unwrap_or(top).max(if top < 0 { bottom - 1 } else { top });
    for y in top..=last {
        let row = &g[Line(y)];
        let wraps = row[Column(columns - 1)].flags.contains(Flags::WRAPLINE);
        let end = if wraps { columns } else { (0..columns).rev().find(|x| !empty(&row[Column(*x)])).map_or(0, |x| x + 1) };
        for x in 0..end {
            let c = &row[Column(x)];
            if c.flags.intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) { continue }
            style(&pen, c, out);
            pen = c.clone();
            out.push(if c.c == '\t' { ' ' } else { c.c });
            out.extend(c.zerowidth().into_iter().flatten());
        }
        if y < last && !wraps { style(&pen, &blank, out); pen = blank.clone(); *out += "\r\n" }
    }
    style(&pen, &blank, out);
    let _ = write!(out, "\x1b[{};{}H", cursor.point.line.0 + 1, cursor.point.column.0 + 1);
    style(&blank, &cursor.template, out);
}
fn empty(c: &Cell) -> bool { c.c == ' ' && c.bg == Color::Named(NamedColor::Background) && !c.flags.intersects(Flags::INVERSE | Flags::ALL_UNDERLINES | Flags::STRIKEOUT | Flags::WRAPLINE) }

const LOOKS: Flags = Flags::INVERSE.union(Flags::BOLD).union(Flags::ITALIC).union(Flags::DIM).union(Flags::HIDDEN).union(Flags::STRIKEOUT).union(Flags::ALL_UNDERLINES);
/// The codes that change the pen from one cell's look to another's.
fn style(from: &Cell, to: &Cell, out: &mut String) {
    let (a, b) = (from.hyperlink(), to.hyperlink());
    if a != b { let _ = match &b { Some(l) => write!(out, "\x1b]8;id={};{}\x1b\\", l.id(), l.uri()), None => write!(out, "\x1b]8;;\x1b\\") }; }
    if (from.fg, from.bg, from.flags & LOOKS, from.underline_color()) == (to.fg, to.bg, to.flags & LOOKS, to.underline_color()) { return }
    *out += "\x1b[0";
    for (f, code) in [(Flags::BOLD, "1"), (Flags::DIM, "2"), (Flags::ITALIC, "3"), (Flags::UNDERLINE, "4"), (Flags::DOUBLE_UNDERLINE, "4:2"), (Flags::UNDERCURL, "4:3"), (Flags::DOTTED_UNDERLINE, "4:4"), (Flags::DASHED_UNDERLINE, "4:5"), (Flags::INVERSE, "7"), (Flags::HIDDEN, "8"), (Flags::STRIKEOUT, "9")] { if to.flags.contains(f) { out.push(';'); *out += code } }
    color(to.fg, 38, out);
    color(to.bg, 48, out);
    if let Some(c) = to.underline_color() { color(c, 58, out) }
    out.push('m');
}
fn color(c: Color, base: u8, out: &mut String) {
    let _ = match c {
        Color::Spec(Rgb { r, g, b }) => write!(out, ";{base};2;{r};{g};{b}"),
        Color::Indexed(n) => write!(out, ";{base};5;{n}"),
        Color::Named(n) if (n as usize) < 16 => write!(out, ";{base};5;{}", n as usize),
        Color::Named(_) => Ok(()), // the terminal's own
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    const SIZE: Size = Size { cols: 20, rows: 5 };
    fn all(s: &mut Screen) -> Vec<String> { let g = s.term.grid(); (-(g.history_size() as i32)..5).map(|y| (0..20).map(|x| g[Line(y)][Column(x)].c).collect()).collect() }

    #[test]
    fn a_snapshot_draws_the_same_screen() {
        for text in ["plain\r\n\x1b[1;31mred\x1b[0m and \x1b[38;2;1;2;3;48;5;4mcolor\x1b[0m", &"a long line that wraps around twice, really 日本語 ok\r\n".repeat(9), "one\r\ntwo\x1b[?1049hsecond screen\x1b[3;4Hhere", "\x1b[2;3H\x1b[?25l\x1b[?2004h\x1b[7mpen", ""] {
            let (mut a, mut b) = (Screen::new(SIZE, FEW), Screen::new(SIZE, FEW));
            a.feed(text);
            let shot = a.snapshot();
            b.feed(&shot);
            assert_eq!(all(&mut a), all(&mut b), "{text:?} {shot:?}");
            assert_eq!(a.term.grid().cursor.point, b.term.grid().cursor.point, "{text:?}");
            assert_eq!(a.term.mode(), b.term.mode());
            assert_eq!(shot, b.snapshot());
            if text.contains("1049h") { for s in [&mut a, &mut b] { s.feed("\x1b[?1049l"); assert!(s.visible().starts_with("one\ntwo\n")) } }
        }
    }
    #[test]
    fn the_screen_is_read_the_way_the_window_reads_its_terminal() {
        let mut s = Screen::new(SIZE, FEW);
        s.feed("top\r\n> \x1b[2mTry it\x1b[0m\x1b[2;3H");
        let r = s.read();
        assert_eq!((r["x"].as_u64(), r["y"].as_u64(), r["cols"].as_u64()), (Some(2), Some(1), Some(20)));
        assert_eq!(r["rows"][1], serde_json::json!({ "text": "> Try it", "bright": ">" }), "dim letters are spaces in what is bright");
        assert_eq!(r["rows"][0]["text"], "top");
        assert_eq!(r["rows"].as_array().map(Vec::len), Some(5));
    }
    #[test]
    fn questions_are_answered_and_alerts_heard() {
        let mut s = Screen::new(SIZE, FEW);
        assert_eq!(s.feed("\x1b]11;?\x1b\\"), [Said::Answer("\x1b]11;rgb:1313/2020/2a2a\x1b\\".into())]);
        assert!(matches!(&s.feed("\x1b[6n")[..], [Said::Answer(a)] if a == "\x1b[1;1R"));
        assert_eq!(s.feed("\x1b]0;Title\x07"), [Said::Title("Title".into())]);
        assert_eq!(s.feed("\x1b]9;4;1;50\x07\x1b]9;Approval reque"), []);
        assert_eq!(s.feed("sted: x\x1b\\"), [Said::Notice("Approval requested: x".into())]);
    }
}
