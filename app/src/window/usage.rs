//! What a chat has used, from the numbers its agent writes down. Nothing here is estimated.
use crate::{base::{logs::time, now, types::Agent}, re};
use serde::Serialize;
use serde_json::Value;

#[derive(Clone, PartialEq, Debug, Serialize)]
pub struct Limit { /** How long the limit lasts, in minutes. */ minutes: i64, used: f64, resets: Option<i64> }
#[derive(Clone, Default, PartialEq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Used {
    /// How much the agent was holding at its last answer, in tokens, and how much fits. Claude does not say what fits.
    pub context: Option<u64>, pub fits: Option<u64>,
    /// All of the chat. "Again" was read from the agent's cache.
    pub sent: u64, pub again: u64, pub written: u64,
    pub limits: Vec<Limit>, pub model: Option<String>, pub at: i64,
    /// How hard it thinks, as the agent last asked for it: low, medium, high and the like.
    pub effort: Option<String>,
    /// The beginning of a very long chat was not counted.
    pub part: bool,
    /// The last answer. Claude writes it down several times as it grows.
    #[serde(skip)] last: (String, [u64; 3]),
}

impl Used {
    pub fn line(&mut self, agent: Agent, line: &str) {
        let parse = |mark: &str| line.contains(mark).then(|| serde_json::from_str::<Value>(line).ok()).flatten();
        // the lines that say it are long, so they are not parsed
        let effort = match agent {
            Agent::Claude if line.starts_with("{\"type\":\"api-request\"") && line.contains("\"querySource\":\"repl_main_thread\"") => re!(r#""output_config":\{[^{}]*"effort":"(\w+)""#).captures(line).ok().flatten(),
            Agent::Codex if line.contains("\"type\":\"turn_context\"") => re!(r#""effort":"(\w+)""#).captures(line).ok().flatten(),
            _ => None,
        };
        if let Some(e) = effort { self.effort = Some(e[1].to_owned()) }
        if agent == Agent::Codex && line.contains("\"type\":\"turn_context\"") && let Ok(Some(m)) = re!(r#""model":"([^"]+)""#).captures(line) { self.model = Some(m[1].to_owned()) }
        match agent {
            Agent::Claude => if let Some(m) = parse("\"usage\"").filter(|m| m["type"] == "assistant") { self.claude(&m) },
            Agent::Codex => if let Some(m) = parse("\"token_count\"").filter(|m| m["payload"]["type"] == "token_count") { self.codex(&m) },
            _ => {}
        }
    }
    fn claude(&mut self, m: &Value) {
        let (u, n) = (&m["message"]["usage"], |v: &Value| v.as_u64().unwrap_or(0));
        let (id, model) = (m["message"]["id"].as_str().unwrap_or(""), m["message"]["model"].as_str().unwrap_or(""));
        if !u.is_object() || model == "<synthetic>" { return }
        let (fresh, again, written) = (n(&u["input_tokens"]) + n(&u["cache_creation_input_tokens"]), n(&u["cache_read_input_tokens"]), n(&u["output_tokens"]));
        let before = if !id.is_empty() && self.last.0 == id { self.last.1 } else { [0; 3] };
        for (sum, new, old) in [(&mut self.sent, fresh, before[0]), (&mut self.again, again, before[1]), (&mut self.written, written, before[2])] { *sum = (*sum + new).saturating_sub(old) }
        self.last = (id.into(), [fresh, again, written]);
        // a helper it started has a context of its own
        if m["isSidechain"] != true { self.context = Some(fresh + again); self.model = Some(model.into()); self.at = time(m["timestamp"].as_str().unwrap_or("")) }
    }
    fn codex(&mut self, m: &Value) {
        let (info, limits) = (&m["payload"]["info"], &m["payload"]["rate_limits"]);
        let n = |v: &Value| v.as_u64().unwrap_or(0);
        if info.is_object() {
            let all = &info["total_token_usage"];
            let again = n(&all["cached_input_tokens"]);
            (self.sent, self.again, self.written) = (n(&all["input_tokens"]).saturating_sub(again), again, n(&all["output_tokens"]));
            (self.context, self.fits) = (info["last_token_usage"]["input_tokens"].as_u64(), info["model_context_window"].as_u64());
        }
        if limits.is_object() {
            self.limits = [&limits["primary"], &limits["secondary"]].into_iter().filter_map(|l| Some(Limit { minutes: l["window_minutes"].as_i64()?, used: l["used_percent"].as_f64()?, resets: l["resets_at"].as_i64().map(|t| t * 1000) })).collect();
        }
        self.at = time(m["timestamp"].as_str().unwrap_or(""));
    }
    /// A limit that was reset since has nothing to say anymore.
    pub fn fresh(mut self) -> Self { self.limits.retain(|l| l.resets.is_none_or(|t| t > now())); self }
}

#[test]
fn each_agents_numbers_are_understood() {
    let mut c = Used::default();
    let say = |id: &str, n: [u64; 4], side: bool| format!(r#"{{"type":"assistant","isSidechain":{side},"timestamp":"2026-12-16T12:00:00Z","message":{{"id":"{id}","model":"claude-opus-5-5","usage":{{"input_tokens":{},"cache_creation_input_tokens":{},"cache_read_input_tokens":{},"output_tokens":{}}}}}}}"#, n[0], n[1], n[2], n[3]);
    for l in [say("a", [2, 100, 0, 5], false), say("a", [2, 100, 0, 50], false), say("b", [3, 10, 100, 7], false), say("c", [1, 1, 1, 1], true)] { c.line(Agent::Claude, &l) }
    assert_eq!((c.context, c.fits, c.sent, c.again, c.written), (Some(113), None, 117, 101, 58), "one answer is counted once, and a helper does not change the context");
    let mut x = Used::default();
    let at = now() / 1000 + 60;
    x.line(Agent::Codex, &format!(r#"{{"timestamp":"2026-12-16T12:00:00Z","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":1000,"cached_input_tokens":900,"output_tokens":30}},"last_token_usage":{{"input_tokens":400}},"model_context_window":4000}},"rate_limits":{{"primary":{{"used_percent":11.0,"window_minutes":10080,"resets_at":{at}}},"secondary":{{"used_percent":5.0,"window_minutes":300,"resets_at":1}}}}}}}}"#));
    assert_eq!((x.context, x.fits, x.sent, x.again, x.written), (Some(400), Some(4000), 100, 900, 30));
    x.line(Agent::Codex, r#"{"timestamp":"2026-12-16T12:00:00Z","type":"turn_context","payload":{"model":"gpt-5","effort":"high"}}"#);
    c.line(Agent::Claude, r#"{"type":"api-request","querySource":"repl_main_thread","params":{"output_config":{"effort":"xhigh"}}}"#);
    c.line(Agent::Claude, r#"{"type":"api-request","querySource":"agent_tool","params":{"output_config":{"effort":"low"}}}"#);
    assert_eq!((x.effort.as_deref(), c.effort.as_deref()), (Some("high"), Some("xhigh")), "a helper's effort is its own");
    assert_eq!(x.model.as_deref(), Some("gpt-5"), "Codex says its model where it says its effort");
    assert_eq!(x.fresh().limits, [Limit { minutes: 10080, used: 11.0, resets: Some(at * 1000) }]);
}
