use std::cmp::Ordering;
use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Version(pub u64, pub u64, pub u64);

impl Version {
    pub fn parse(text: &str) -> Option<Self> {
        let mut parts = text.trim().split('.').map(|part| part.parse::<u64>().ok());
        let version = Self(parts.next()??, parts.next()??, parts.next()??);
        parts.next().is_none().then_some(version)
    }
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

pub fn compare(a: &str, b: &str) -> Ordering {
    match (Version::parse(a), Version::parse(b)) {
        (Some(a), Some(b)) => a.cmp(&b),
        _ => a.cmp(b),
    }
}

/// Splits `Owner-Name-1.2.3`. Legacy team names may contain dashes, so only the last segment is the version.
pub fn split_dependency(dependency: &str) -> Option<(&str, &str)> {
    let (full_name, version) = dependency.rsplit_once('-')?;
    if !full_name.contains('-') || Version::parse(version).is_none() {
        return None;
    }
    Some((full_name, version))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_orders_numerically() {
        assert_eq!(Version::parse("1.10.0"), Some(Version(1, 10, 0)));
        assert!(Version::parse("1.10.0") > Version::parse("1.9.9"));
        assert_eq!(Version::parse("1.2"), None);
        assert_eq!(Version::parse("1.2.3.4"), None);
        assert_eq!(compare("2.0.0", "10.0.0"), Ordering::Less);
    }

    #[test]
    fn splits_dependency_strings() {
        assert_eq!(split_dependency("BepInEx-BepInExPack-5.4.2100"), Some(("BepInEx-BepInExPack", "5.4.2100")));
        assert_eq!(split_dependency("Some-Team-With-Dash-Mod-1.0.0"), Some(("Some-Team-With-Dash-Mod", "1.0.0")));
        assert_eq!(split_dependency("NoVersion-Mod"), None);
        assert_eq!(split_dependency("Mod-1.0.0"), None);
    }
}
