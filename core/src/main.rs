use shaa_core::pilot_policy;

fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let allow = match args.as_slice() {
        [command, action, state] if command == "policy" => {
            pilot_policy(&action.to_string_lossy(), &state.to_string_lossy())
        }
        _ => false,
    };
    println!("{}", if allow { "allow" } else { "deny" });
}
