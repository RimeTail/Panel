use shared::ignore_list::IgnoreList;

const MAX_NAME_BYTES: usize = 255;
const MAX_PATTERNS: usize = 20;

pub fn is_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME_BYTES
        && !matches!(name, "." | "..")
        && !name
            .chars()
            .any(|character| character == '/' || character.is_control())
}

pub fn normalize(path: &str) -> Option<String> {
    let parts: Vec<&str> = path
        .trim()
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();

    parts
        .iter()
        .all(|part| is_name(part))
        .then(|| format!("/{}", parts.join("/")))
}

pub fn join(root: &str, path: &str) -> String {
    match (root.trim_end_matches('/'), path) {
        ("", "") => "/".to_owned(),
        (root, "") => root.to_owned(),
        (root, path) => format!("{root}/{path}"),
    }
}

pub struct Filters {
    include: Option<IgnoreList>,
    exclude: Option<IgnoreList>,
}

fn compile(patterns: &[String]) -> Result<Option<IgnoreList>, &'static str> {
    let patterns: Vec<&str> = patterns
        .iter()
        .map(|pattern| pattern.trim())
        .filter(|pattern| !pattern.is_empty())
        .collect();
    if patterns.is_empty() {
        return Ok(None);
    }
    if patterns.len() > MAX_PATTERNS
        || patterns
            .iter()
            .any(|pattern| pattern.len() > MAX_NAME_BYTES || pattern.starts_with(['!', '#']))
    {
        return Err("a filter is not valid");
    }

    IgnoreList::try_from_lines(patterns)
        .map(Some)
        .map_err(|_| "a filter is not valid")
}

impl Filters {
    pub fn new(include: &[String], exclude: &[String]) -> Result<Self, &'static str> {
        Ok(Self {
            include: compile(include)?,
            exclude: compile(exclude)?,
        })
    }

    pub fn excludes(&self, path: &str, directory: bool) -> bool {
        self.exclude
            .as_ref()
            .is_some_and(|list| list.is_ignored(path.as_ref(), directory))
    }

    pub fn includes(&self, path: &str, directory: bool) -> bool {
        self.include
            .as_ref()
            .is_none_or(|list| list.is_ignored(path.as_ref(), directory))
    }
}

#[cfg(test)]
mod tests {
    use super::{Filters, is_name, join, normalize};

    #[test]
    fn paths_cannot_leave_the_server() {
        assert_eq!(
            normalize(" world//region/ ").as_deref(),
            Some("/world/region")
        );
        assert_eq!(normalize("").as_deref(), Some("/"));
        for path in ["/a/../b", "..", "a/./b", "a\r\nDELE b", "a\0"] {
            assert!(normalize(path).is_none(), "{path:?}");
        }
        assert!(!is_name("a/b"));
        assert_eq!(join("/", "a/b"), "/a/b");
        assert_eq!(join("/x", ""), "/x");
        assert_eq!(join("/", ""), "/");
    }

    #[test]
    fn filters_pick_files() {
        let list = |patterns: &[&str]| {
            patterns
                .iter()
                .map(|&pattern| pattern.to_owned())
                .collect::<Vec<_>>()
        };
        let filters =
            Filters::new(&list(&["*.jar", "world/"]), &list(&["logs/", "*.tmp"])).unwrap();
        assert!(filters.includes("plugins/a.jar", false));
        assert!(filters.includes("world", true));
        assert!(!filters.includes("server.properties", false));
        assert!(filters.excludes("logs", true));
        assert!(!filters.excludes("logs", false));
        assert!(filters.excludes("plugins/x.tmp", false));
        assert!(Filters::new(&[], &[]).unwrap().includes("anything", false));
        assert!(Filters::new(&vec!["a".to_owned(); 21], &[]).is_err());
        assert!(Filters::new(&list(&["!a"]), &[]).is_err());
    }
}
