use serde::Serialize;

const GENERIC_WATTS: f64 = 150.0;

fn documented_watts(brand: &str, model: &str) -> Option<f64> {
    Some(match (brand, model) {
        // Mac mini: https://support.apple.com/en-us/103253 and /102852.
        ("Apple M6", "Mac18,5") => 70.0,
        ("Apple M5 Pro", "Mac17,16") => 145.0,
        ("Apple M4", "Mac16,10" | "Mac16,11") => 65.0,
        ("Apple M4 Pro", "Mac16,10" | "Mac16,11") => 140.0,
        ("Apple M2", "Mac14,3") => 50.0,
        ("Apple M2 Pro", "Mac14,12") => 100.0,
        ("Apple M1", "Macmini9,1") => 39.0,
        // Mac Studio: https://support.apple.com/en-us/102027 and /102231.
        ("Apple M5 Max", "Mac17,14") => 200.0,
        ("Apple M5 Ultra", "Mac17,15") => 385.0,
        ("Apple M4 Max", "Mac16,9") => 145.0,
        ("Apple M3 Ultra", "Mac15,14") => 270.0,
        ("Apple M2 Max", "Mac14,13") => 145.0,
        ("Apple M2 Ultra", "Mac14,14") => 295.0,
        ("Apple M1 Max", "Mac13,1") => 115.0,
        ("Apple M1 Ultra", "Mac13,2") => 215.0,
        // iMac power: https://support.apple.com/en-us/109513
        // Model IDs: https://support.apple.com/en-gb/108054
        // The shared Mac18,2 in https://support.apple.com/en-la/108054 uses the higher figure.
        ("Apple M6", "Mac18,3") => 70.0,
        ("Apple M6", "Mac18,4" | "Mac18,2") => 85.0,
        ("Apple M4", "Mac16,2") => 100.0,
        ("Apple M4", "Mac16,3") => 105.0,
        ("Apple M3", "Mac15,4") => 70.0,
        ("Apple M3", "Mac15,5") => 85.0,
        ("Apple M1", "iMac21,1") => 84.0,
        ("Apple M1", "iMac21,2") => 80.0,
        // Mac Pro: https://support.apple.com/en-us/102839 and /102887.
        ("Apple M2 Ultra", "Mac14,8") => 330.0,
        _ => return None,
    })
}

fn estimated_watts(brand: &str, model: &str) -> f64 {
    // Apple Silicon MacBook Air identifiers: https://support.apple.com/en-us/102869.
    if matches!(
        model,
        "MacBookAir10,1"
            | "Mac14,2"
            | "Mac14,15"
            | "Mac15,12"
            | "Mac15,13"
            | "Mac16,12"
            | "Mac16,13"
            | "Mac17,3"
            | "Mac17,4"
    ) {
        return 45.0;
    }
    let Some(chip) = brand.strip_prefix("Apple M") else {
        return GENERIC_WATTS;
    };
    let (generation, tier) = chip.split_once(' ').unwrap_or((chip, ""));
    if generation.parse::<u16>().is_err() {
        return GENERIC_WATTS;
    }
    match tier {
        "" => 75.0,
        "Pro" => 125.0,
        "Max" => 175.0,
        "Ultra" => 350.0,
        _ => GENERIC_WATTS,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PowerScale {
    source: Source,
    watts: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Source {
    Table,
    Estimate,
}

impl Default for PowerScale {
    fn default() -> Self {
        Self {
            source: Source::Estimate,
            watts: GENERIC_WATTS,
        }
    }
}

impl PowerScale {
    pub fn for_mac(brand: &str, model: &str) -> Self {
        match documented_watts(brand, model) {
            Some(watts) => Self {
                source: Source::Table,
                watts,
            },
            None => Self {
                source: Source::Estimate,
                watts: estimated_watts(brand, model),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn documented_scale_matches_both_model_and_chip() {
        assert_eq!(documented_watts("Apple M4", "Mac16,10"), Some(65.0));
        assert_eq!(documented_watts("Apple M4 Pro", "Mac16,10"), Some(140.0));
        assert_eq!(documented_watts("Apple M4", "Mac16,11"), Some(65.0));
        assert_eq!(documented_watts("Apple M4 Pro", "Mac16,11"), Some(140.0));
        assert_eq!(documented_watts("Apple M5 Ultra", "Mac17,15"), Some(385.0));
        assert_eq!(documented_watts("Apple M4", "Mac16,2"), Some(100.0));
        assert_eq!(documented_watts("Apple M4", "Mac16,3"), Some(105.0));
        assert_eq!(documented_watts("Apple M6", "Mac18,2"), Some(85.0));
        assert_eq!(documented_watts("Apple M6", "Mac18,3"), Some(70.0));
        assert_eq!(documented_watts("Apple M6", "Mac18,4"), Some(85.0));
        assert_eq!(documented_watts("Apple M2 Ultra", "Mac14,8"), Some(330.0));
        assert_eq!(documented_watts("Apple M4", "Mac16,12"), None);
        assert_eq!(documented_watts("Apple M5", "Mac17,15"), None);
        assert_eq!(documented_watts("", "Mac17,15"), None);
        assert_eq!(documented_watts("Apple M4", ""), None);
    }

    #[test]
    fn scale_prefers_a_table_match_then_a_fixed_machine_or_chip_class() {
        for (brand, model, source, watts) in [
            ("Apple M4", "Mac16,10", Source::Table, 65.0),
            ("Apple M4", "Mac16,12", Source::Estimate, 45.0),
            ("", "Mac16,13", Source::Estimate, 45.0),
            ("Apple M4", "unknown", Source::Estimate, 75.0),
            ("Apple M5 Pro", "unknown", Source::Estimate, 125.0),
            ("Apple M5 Max", "unknown", Source::Estimate, 175.0),
            ("Apple M5 Ultra", "Mac17,15", Source::Table, 385.0),
            ("Apple M5 Ultra", "unknown", Source::Estimate, 350.0),
            ("Apple Mystery", "unknown", Source::Estimate, 150.0),
            ("", "", Source::Estimate, 150.0),
        ] {
            let scale = PowerScale::for_mac(brand, model);
            assert_eq!(scale, PowerScale { source, watts });
            assert!((20.0..=500.0).contains(&scale.watts));
        }
        assert_eq!(PowerScale::default(), PowerScale::for_mac("", ""));
    }
}
