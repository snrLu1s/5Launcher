/// Minimal reader for Valve's text KeyValues format (libraryfolders.vdf, appmanifest_*.acf).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Vdf {
    Text(String),
    Block(Vec<(String, Vdf)>),
}

impl Vdf {
    pub fn get(&self, key: &str) -> Option<&Vdf> {
        match self {
            Vdf::Block(entries) => entries.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|(_, v)| v),
            Vdf::Text(_) => None,
        }
    }

    pub fn text(&self) -> Option<&str> {
        match self {
            Vdf::Text(text) => Some(text),
            Vdf::Block(_) => None,
        }
    }

    pub fn entries(&self) -> &[(String, Vdf)] {
        match self {
            Vdf::Block(entries) => entries,
            Vdf::Text(_) => &[],
        }
    }
}

enum Token {
    Text(String),
    Open,
    Close,
}

fn tokenize(input: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '{' => tokens.push(Token::Open),
            '}' => tokens.push(Token::Close),
            '/' if chars.peek() == Some(&'/') => {
                for next in chars.by_ref() {
                    if next == '\n' {
                        break;
                    }
                }
            }
            '"' => {
                let mut text = String::new();
                while let Some(next) = chars.next() {
                    match next {
                        '"' => break,
                        '\\' => match chars.next() {
                            Some('n') => text.push('\n'),
                            Some('t') => text.push('\t'),
                            Some(other) => text.push(other),
                            None => break,
                        },
                        other => text.push(other),
                    }
                }
                tokens.push(Token::Text(text));
            }
            c if c.is_whitespace() => {}
            c => {
                let mut text = String::from(c);
                while let Some(&next) = chars.peek() {
                    if next.is_whitespace() || next == '{' || next == '}' || next == '"' {
                        break;
                    }
                    text.push(next);
                    chars.next();
                }
                tokens.push(Token::Text(text));
            }
        }
    }
    tokens
}

pub fn parse(input: &str) -> Vdf {
    let tokens = tokenize(input);
    let mut position = 0;
    parse_block(&tokens, &mut position)
}

fn parse_block(tokens: &[Token], position: &mut usize) -> Vdf {
    let mut entries = Vec::new();
    while *position < tokens.len() {
        let key = match &tokens[*position] {
            Token::Close => {
                *position += 1;
                break;
            }
            Token::Open => {
                *position += 1;
                continue;
            }
            Token::Text(key) => key.clone(),
        };
        *position += 1;
        match tokens.get(*position) {
            Some(Token::Open) => {
                *position += 1;
                entries.push((key, parse_block(tokens, position)));
            }
            Some(Token::Text(value)) => {
                entries.push((key, Vdf::Text(value.clone())));
                *position += 1;
            }
            Some(Token::Close) | None => break,
        }
    }
    Vdf::Block(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_library_folders() {
        let input = r#"
"libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"apps"
		{
			"228980"		"357183052"
		}
	}
	"1"
	{
		"path"		"D:\\SteamLibrary"
		"apps"
		{
			"1966720"		"1092468793"
		}
	}
}"#;
        let root = parse(input);
        let folders = root.get("libraryfolders").unwrap();
        assert_eq!(folders.entries().len(), 2);
        let second = folders.get("1").unwrap();
        assert_eq!(second.get("path").unwrap().text(), Some("D:\\SteamLibrary"));
        assert!(second.get("apps").unwrap().get("1966720").is_some());
    }

    #[test]
    fn handles_comments_and_escaped_quotes() {
        let root = parse("// header\n\"AppState\" { \"name\" \"Say \\\"hi\\\"\" \"installdir\" \"Lethal Company\" }");
        let state = root.get("AppState").unwrap();
        assert_eq!(state.get("name").unwrap().text(), Some("Say \"hi\""));
        assert_eq!(state.get("installdir").unwrap().text(), Some("Lethal Company"));
    }
}
