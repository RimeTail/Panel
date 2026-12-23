#![allow(clippy::default_constructed_unit_structs)]
#![allow(unused_imports)]

use shared::extensions::{ConstructedExtension, distr::MetadataToml};
use std::sync::Arc;

pub fn list() -> Vec<ConstructedExtension> {
    vec![
        ConstructedExtension {
            metadata_toml: MetadataToml {
                package_name: "com.rimetail.tools".to_string(),
                name: "RimeTail Tools".to_string(),
                panel_version: semver::VersionReq::parse(">=1.2.0").unwrap(),
                license_text: None,
            },
            package_name: "com.rimetail.tools",
            description: "Free rimetail.com addresses for Minecraft servers.",
            authors: &["infectedwarelol"],
            version: semver::Version::parse("1.0.0").unwrap(),
            extension: Arc::new(com_rimetail_tools::ExtensionStruct::default()),
        },
    ]
}
