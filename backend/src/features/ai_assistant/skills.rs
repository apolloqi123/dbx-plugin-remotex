//! Local skill discovery (`SKILL.md`) for AI context attachments.
//!
//! Skills live on the DBX host, not the workbench target. The panel lists them
//! with checkboxes and injects the selected `SKILL.md` bodies into the planner
//! prompt, so OpenCode's own disabled skill tool is not needed.
//!
//! Search roots (first match wins per name, duplicates are reported):
//! `~/.agents/skills`, `~/.config/opencode/skills`, `~/.claude/skills`,
//! `~/.codex/skills`, plus the same names under a local project directory.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

const MAX_SKILLS: usize = 500;
const MAX_SKILL_BYTES: usize = 256 * 1024;
const MAX_DESCRIPTION_CHARS: usize = 400;

struct SkillRoot {
    label: &'static str,
    path: PathBuf,
}

fn roots(home: &Path, project: Option<&Path>) -> Vec<SkillRoot> {
    let mut out = vec![
        SkillRoot {
            label: "agents",
            path: home.join(".agents").join("skills"),
        },
        SkillRoot {
            label: "opencode",
            path: home.join(".config").join("opencode").join("skills"),
        },
        SkillRoot {
            label: "claude",
            path: home.join(".claude").join("skills"),
        },
        SkillRoot {
            label: "codex",
            path: home.join(".codex").join("skills"),
        },
    ];
    if let Some(project) = project {
        for label in ["agents", "opencode", "claude", "codex"] {
            let dir = match label {
                "agents" => project.join(".agents").join("skills"),
                "opencode" => project.join(".opencode").join("skills"),
                "claude" => project.join(".claude").join("skills"),
                _ => project.join(".codex").join("skills"),
            };
            out.push(SkillRoot {
                label: "project",
                path: dir,
            });
        }
    }
    out
}

struct ParsedSkill {
    name: String,
    description: String,
}

/// One `SKILL.md` found under a scan root. `lexical` is what the panel sees
/// (and what `read` must match exactly); `canonical` follows symlinks and is
/// used for deduplication and for opening the file.
struct DiscoveredSkill {
    label: &'static str,
    lexical: PathBuf,
    canonical: PathBuf,
}

/// Walks every root, following directory symlinks but never a file symlink
/// whose target is not itself named `SKILL.md`.
fn discover(home: &Path, project: Option<&Path>) -> (Vec<SkillRoot>, Vec<DiscoveredSkill>) {
    let mut directories = Vec::new();
    let mut found = Vec::new();
    let mut seen = std::collections::HashSet::new();
    'roots: for root in roots(home, project) {
        if !root.path.is_dir() {
            continue;
        }
        let Ok(read) = std::fs::read_dir(&root.path) else {
            continue;
        };
        let label = root.label;
        directories.push(SkillRoot {
            label,
            path: root.path.clone(),
        });
        for entry in read.flatten() {
            if found.len() >= MAX_SKILLS {
                break 'roots;
            }
            let skill_dir = entry.path();
            let Ok(metadata) = std::fs::metadata(&skill_dir) else {
                continue;
            };
            if !metadata.is_dir() {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            let skill_file = skill_dir.join("SKILL.md");
            if !skill_file.is_file() {
                continue;
            }
            let Ok(canonical) = std::fs::canonicalize(&skill_file) else {
                continue;
            };
            // A file symlink named SKILL.md pointing at some other file is not
            // a skill; only directory symlinks (whose target still has a
            // SKILL.md basename) are accepted.
            if canonical.file_name().and_then(|name| name.to_str()) != Some("SKILL.md") {
                continue;
            }
            if !seen.insert(canonical.clone()) {
                continue;
            }
            found.push(DiscoveredSkill {
                label,
                lexical: skill_file,
                canonical,
            });
        }
    }
    (directories, found)
}

fn unquote(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2 {
        let first = trimmed.as_bytes()[0] as char;
        let last = trimmed.as_bytes()[trimmed.len() - 1] as char;
        if (first == '"' && last == '"') || (first == '\'' && last == '\'') {
            return trimmed[1..trimmed.len() - 1].to_string();
        }
    }
    trimmed.to_string()
}

fn clip_chars(text: &str, max: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max {
        return trimmed.to_string();
    }
    let head: String = trimmed.chars().take(max.saturating_sub(1)).collect();
    format!("{head}…")
}

/// Parses YAML frontmatter (`name`, `description`) with a heading/paragraph
/// fallback for plain Markdown skills.
fn parse_skill(text: &str, fallback_name: &str) -> ParsedSkill {
    let text = text.trim_start_matches('\u{feff}');
    let lines: Vec<&str> = text.lines().collect();
    let mut body_start = 0;
    let mut name = String::new();
    let mut description = String::new();
    if lines.first().map(|line| line.trim()) == Some("---") {
        let mut block_key: Option<&str> = None;
        let mut block_value: Vec<String> = Vec::new();
        for (index, line) in lines.iter().enumerate().skip(1) {
            let trimmed = line.trim();
            if trimmed == "---" {
                if let Some(key) = block_key.take() {
                    if key == "description" && description.is_empty() {
                        description = block_value.join(" ");
                    }
                }
                body_start = index + 1;
                break;
            }
            if line.starts_with(' ') || line.starts_with('\t') {
                if block_key.is_some() {
                    block_value.push(trimmed.to_string());
                }
                continue;
            }
            if let Some(key) = block_key.take() {
                if key == "description" && description.is_empty() {
                    description = block_value.join(" ");
                }
                block_value.clear();
            }
            let Some((key, value)) = trimmed.split_once(':') else {
                continue;
            };
            let value = unquote(value);
            match key.trim() {
                "name" if !value.is_empty() && value != ">" && value != "|" => name = value,
                "description" if !value.is_empty() && value != ">" && value != "|" => {
                    description = value
                }
                "description" => block_key = Some("description"),
                _ => {}
            }
        }
    }
    let body = lines[body_start..].join("\n");
    if name.is_empty() {
        name = body
            .lines()
            .find_map(|line| line.trim().strip_prefix("# ").map(str::trim))
            .filter(|heading| !heading.is_empty())
            .unwrap_or(fallback_name)
            .to_string();
    }
    if description.is_empty() {
        description = body
            .lines()
            .map(str::trim)
            .find(|line| {
                !line.is_empty()
                    && !line.starts_with('#')
                    && !line.starts_with("```")
                    && !line.starts_with('-')
            })
            .unwrap_or("")
            .to_string();
    }
    ParsedSkill {
        name: clip_chars(&name, 120),
        description: clip_chars(&description, MAX_DESCRIPTION_CHARS),
    }
}

fn read_skill_text(path: &Path) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    use std::io::Read;
    file.take(u64::try_from(MAX_SKILL_BYTES + 1).ok()?)
        .read_to_end(&mut bytes)
        .ok()?;
    bytes.truncate(MAX_SKILL_BYTES);
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Scans every known skill root. Returns `{skills, directories, duplicates}`.
pub(crate) fn scan(home: &Path, project: Option<&Path>) -> Value {
    let (directories, discovered) = discover(home, project);
    let mut by_name: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    let mut skills = Vec::new();
    for skill in discovered {
        let Some(name) = skill
            .lexical
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        let Some(text) = read_skill_text(&skill.canonical) else {
            continue;
        };
        let parsed = parse_skill(&text, &name);
        // 对外保留 skill 根下的原始路径（symlink 条目也能按根校验），
        // canonical 只用于跨目录去重与读取。
        let path = skill.lexical.to_string_lossy().into_owned();
        by_name
            .entry(parsed.name.clone())
            .or_default()
            .push((skill.label.to_string(), path.clone()));
        skills.push(json!({
            "name": parsed.name,
            "description": parsed.description,
            "source": skill.label,
            "path": path,
        }));
    }
    skills.sort_by(|left, right| {
        left["name"]
            .as_str()
            .unwrap_or("")
            .to_lowercase()
            .cmp(&right["name"].as_str().unwrap_or("").to_lowercase())
    });
    let duplicates = by_name
        .into_iter()
        .filter(|(_, entries)| entries.len() > 1)
        .map(|(name, _)| name)
        .collect::<Vec<_>>();
    json!({
        "skills": skills,
        "directories": directories
            .iter()
            .map(|root| json!({ "label": root.label, "path": root.path.to_string_lossy() }))
            .collect::<Vec<_>>(),
        "duplicates": duplicates,
    })
}

/// Reads one discovered `SKILL.md`; other paths are rejected.
///
/// Matching against the scan result (not a lexical prefix) is deliberate: a
/// path containing `..` or a symlink that was not discovered cannot be read,
/// while a discovered symlinked skill directory still works because its
/// canonical target was resolved during discovery.
pub(crate) fn read(home: &Path, project: Option<&Path>, path: &str) -> Result<Value, String> {
    if path.trim().is_empty() {
        return Err("ai: skill path is required".to_string());
    }
    let candidate = PathBuf::from(path);
    if !candidate.is_absolute() {
        return Err("ai: skill path must be absolute".to_string());
    }
    if candidate.file_name().and_then(|name| name.to_str()) != Some("SKILL.md") {
        return Err("ai: only SKILL.md files can be read".to_string());
    }
    let (_, discovered) = discover(home, project);
    let Some(skill) = discovered.iter().find(|skill| skill.lexical == candidate) else {
        return Err("ai: skill path is outside the local skill directories".to_string());
    };
    let text = read_skill_text(&skill.canonical)
        .ok_or_else(|| "ai: could not read this skill file".to_string())?;
    Ok(json!({ "content": text, "truncated": false }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_skill(root: &Path, name: &str, body: &str) {
        let dir = root.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), body).unwrap();
    }

    #[test]
    fn parses_frontmatter_and_body_fallbacks() {
        let parsed = parse_skill(
            "---\nname: dogfood\ndescription: Exploratory QA of web apps\n---\n# Body\n",
            "fallback",
        );
        assert_eq!(parsed.name, "dogfood");
        assert_eq!(parsed.description, "Exploratory QA of web apps");

        let parsed = parse_skill("# Heading\nFirst paragraph.\n", "fallback");
        assert_eq!(parsed.name, "Heading");
        assert_eq!(parsed.description, "First paragraph.");

        let parsed = parse_skill(
            "---\nname: folded\ndescription: >\n  one\n  two\n---\n",
            "x",
        );
        assert_eq!(parsed.name, "folded");
        assert_eq!(parsed.description, "one two");
    }

    #[test]
    fn scan_reports_duplicate_names_across_roots() {
        let home = tempfile::tempdir().expect("home");
        let agents = home.path().join(".agents").join("skills");
        let codex = home.path().join(".codex").join("skills");
        write_skill(&agents, "first", "---\nname: shared\ndescription: A\n---\n");
        write_skill(&codex, "second", "---\nname: shared\ndescription: B\n---\n");
        let listing = scan(home.path(), None);
        assert_eq!(listing["skills"].as_array().unwrap().len(), 2);
        assert_eq!(listing["duplicates"][0], "shared");
        let path = listing["skills"][0]["path"].as_str().unwrap();
        let read = read(home.path(), None, path).expect("read");
        assert!(read["content"].as_str().unwrap().contains("shared"));
    }

    #[test]
    fn read_rejects_paths_outside_skill_roots() {
        let home = tempfile::tempdir().expect("home");
        let other = home.path().join("notes").join("SKILL.md");
        std::fs::create_dir_all(other.parent().unwrap()).unwrap();
        std::fs::write(&other, "x").unwrap();
        assert!(read(home.path(), None, other.to_str().unwrap()).is_err());
        assert!(read(home.path(), None, "relative/SKILL.md").is_err());
    }

    #[test]
    fn read_rejects_parent_dir_traversal() {
        let home = tempfile::tempdir().expect("home");
        write_skill(&home.path().join(".agents").join("skills"), "ok", "# ok");
        let secret = home.path().join("notes").join("SKILL.md");
        std::fs::create_dir_all(secret.parent().unwrap()).unwrap();
        std::fs::write(&secret, "secret").unwrap();
        let traversal = home
            .path()
            .join(".agents")
            .join("skills")
            .join("..")
            .join("..")
            .join("notes")
            .join("SKILL.md");
        assert!(read(home.path(), None, traversal.to_str().unwrap()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn read_allows_symlinked_skill_dirs_but_not_file_symlinks() {
        use std::os::unix::fs::symlink;

        let home = tempfile::tempdir().expect("home");
        let store = home.path().join("store");
        write_skill(&store, "linked", "# linked");
        let skills = home.path().join(".agents").join("skills");
        std::fs::create_dir_all(&skills).unwrap();
        symlink(store.join("linked"), skills.join("linked")).unwrap();
        let listing = scan(home.path(), None);
        let linked = listing["skills"]
            .as_array()
            .unwrap()
            .iter()
            .find(|skill| skill["name"] == "linked")
            .expect("linked skill");
        assert_eq!(
            read(home.path(), None, linked["path"].as_str().unwrap()).expect("read")["content"],
            "# linked"
        );

        let secret = home.path().join("secret.txt");
        std::fs::write(&secret, "secret").unwrap();
        std::fs::create_dir_all(skills.join("evil")).unwrap();
        symlink(&secret, skills.join("evil").join("SKILL.md")).unwrap();
        let listing = scan(home.path(), None);
        assert!(!listing["skills"]
            .as_array()
            .unwrap()
            .iter()
            .any(|skill| skill["name"] == "evil"));
        assert!(read(
            home.path(),
            None,
            skills.join("evil").join("SKILL.md").to_str().unwrap()
        )
        .is_err());
    }
}
