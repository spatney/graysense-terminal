//! Shell integration: the shell tells the terminal which folder it's in (OSC 9;9) and where each
//! prompt, command and its output start and end, with the exit code (OSC 133 A/B/D), around the
//! prompt the user already has (oh-my-posh and Starship keep working). PowerShell runs a script
//! that wraps its `prompt` function; Command Prompt gets a `PROMPT` that wraps its own.

use super::Shell;

/// Where a prompt ends: the shell waits for a command.
pub const PROMPT_END: &str = "\x1b]133;B";

/// Wraps PowerShell's `prompt` (once per shell). The exit code comes from `$?` and, for programs,
/// `$LASTEXITCODE`; an empty line, or a command stopped with Ctrl+C, ends without one.
const POWERSHELL: &str = r#"if (-not $global:__graysense) {
    $global:__graysense = @{ Prompt = $function:prompt; Last = $null }
    function global:prompt {
        $ok = $global:?
        $code = $global:LASTEXITCODE
        $e = [char]27; $bel = [char]7
        $g = $global:__graysense
        $out = ''
        $last = Get-History -Count 1
        if ($null -ne $g.Last) {
            if ($last -and $last.Id -ne $g.Last -and $last.ExecutionStatus -ne 'Stopped') {
                $exit = if ($ok) { 0 } elseif ($code -is [int] -and $code -ne 0) { $code } else { 1 }
                $out += "$e]133;D;$exit$bel"
            } else {
                $out += "$e]133;D$bel"
            }
        }
        $g.Last = if ($last) { $last.Id } else { 0 }
        $loc = $executionContext.SessionState.Path.CurrentLocation
        if ($loc.Provider.Name -eq 'FileSystem') { $out += "$e]9;9;`"$($loc.ProviderPath)`"$bel" }
        $out + "$e]133;A$bel" + (& $g.Prompt) + "$e]133;B$bel"
    }
}"#;

/// `shell` with integration, when it's one Graysense knows (custom command lines are left alone).
/// `prompt` is Command Prompt's own `PROMPT`, if it has one.
pub fn integrate(mut shell: Shell, prompt: Option<&str>) -> Shell {
    match shell.id.as_str() {
        "pwsh" | "powershell" => {
            // Encoded, so quoting can't break it and execution policy doesn't apply.
            shell.args.extend(["-NoExit".into(), "-EncodedCommand".into(), encode(POWERSHELL)]);
        }
        "cmd" => {
            let own = prompt.map(str::trim).filter(|p| !p.is_empty()).unwrap_or("$P$G");
            shell.env.push(("PROMPT".into(), format!(r"$E]9;9;$P$E\$E]133;A$E\{own}$E]133;B$E\")));
        }
        _ => {}
    }
    shell
}

/// PowerShell's `-EncodedCommand`: UTF-16LE, base64.
fn encode(script: &str) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    fn shell(id: &str) -> Shell {
        Shell::new(id, id, id.into(), &["-NoLogo"])
    }

    #[test]
    fn powershell_runs_the_prompt_wrapper_and_stays_open() {
        let s = integrate(shell("pwsh"), None);
        assert_eq!(&s.args[..3], ["-NoLogo", "-NoExit", "-EncodedCommand"]);
        let bytes = base64::engine::general_purpose::STANDARD.decode(&s.args[3]).unwrap();
        let units: Vec<u16> = bytes.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        assert_eq!(String::from_utf16(&units).unwrap(), POWERSHELL);
    }

    #[test]
    fn command_prompt_keeps_its_own_prompt_inside_the_marks() {
        let mine = integrate(shell("cmd"), Some("$T$G"));
        assert_eq!(mine.env, [("PROMPT".to_string(), r"$E]9;9;$P$E\$E]133;A$E\$T$G$E]133;B$E\".to_string())]);
        let usual = integrate(shell("cmd"), None);
        assert!(usual.env[0].1.contains(r"133;A$E\$P$G$E]133;B"));
    }

    #[test]
    fn other_shells_are_left_as_they_are() {
        assert_eq!(integrate(shell("custom"), None), shell("custom"));
        assert_eq!(integrate(shell("wsl"), None), shell("wsl"));
    }
}
