//! Stands in for ssh in the tests, so that they never connect to a real server. What it does depends on the server's name.
use std::{env, io::{BufRead, Write}, net::TcpListener, thread::sleep, time::Duration};

fn fail(text: &str) -> ! { eprintln!("{text}"); std::process::exit(255) }

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let end = args.iter().position(|a| a == "--").expect("no --");
    let host = &args[end + 1];
    if args.last().unwrap() == "sh" {
        match host.as_str() {
            "locked" => fail("matt@locked: Permission denied (publickey,password)."),
            "away" => fail("ssh: connect to host away port 22: Connection timed out"),
            _ => {}
        }
        println!("os=Ubuntu 24.04.3 LTS\nup=1054000\nmemory=6871947673 16777216000\ndisk=214748364800 536870912000\nheat=48000\nrestart=1\ncpu=7");
        return;
    }
    if !args.iter().any(|a| a == "-N") {
        println!("ssh {}", serde_json::to_string(&args).unwrap());
        for l in std::io::stdin().lock().lines().map_while(Result::ok) {
            if l.trim() == "drop" { std::process::exit(255) }
            if l.trim() == "exit" { return }
            println!("heard {l}");
            let _ = std::io::stdout().flush();
        }
        return;
    }
    match host.as_str() {
        "locked" => fail("matt@locked: Permission denied (publickey,password)."),
        "changed" => fail("@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed."),
        "away" => fail("ssh: connect to host away port 22: Connection timed out"),
        _ => {}
    }
    let mut at = args[args.iter().position(|a| a == "-L").unwrap() + 1].splitn(3, ':');
    let (address, port) = (at.next().unwrap(), at.next().unwrap());
    let Ok(_listening) = TcpListener::bind(format!("{address}:{port}")) else { fail(&format!("bind [{address}]:{port}: Address already in use")) };
    eprintln!("debug1: Local forwarding listening on {address} port {port}.");
    if host == "drops" { sleep(Duration::from_millis(300)); fail("Connection to drops closed by remote host.") }
    loop { sleep(Duration::from_secs(60)) }
}
