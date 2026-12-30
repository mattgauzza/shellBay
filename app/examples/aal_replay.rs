// Offline probe. Only numeric counts leave the process. Never logs the payload.
#[cfg(not(test))]
#[allow(dead_code)]
#[path = "../src/base/aal.rs"]
mod aal;

#[cfg(not(test))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use std::io::{self, BufRead};
    let enc = aal::TOKENIZER.get_or_init(tiktoken_rs::o200k_base_singleton);
    let mut learner = aal::Learner::default();
    for line in io::stdin().lock().lines() {
        let (stream, input): (u64, String) = serde_json::from_str(&line?)?;
        let original = enc.count_ordinary(&input);
        let mut result = (original, original, false);
        if let Some(wire) = learner.compact(stream, &input) {
            if aal::expand(&wire).as_deref() != Some(input.as_str()) {
                return Err("reconstruction failed".into())
            }
            result = (original, enc.count_ordinary(&wire), aal::has_key(&wire));
        }
        println!("{}", serde_json::to_string(&result)?);
    }
    Ok(())
}
