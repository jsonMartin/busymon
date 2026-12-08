use std::time::Duration;

use serde::Serialize;

pub fn documented_watts(brand: &str, model: &str) -> Option<f64> {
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
        _ => return None,
    })
}

const HOLD: Duration = Duration::from_secs(75);
const HALF_LIFE_SECONDS: f64 = 60.0;
const MAX_SAMPLE_GAP: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy, Serialize)]
pub struct PowerScale {
    source: Source,
    watts: f64,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Source {
    Table,
    PeakHold,
}

struct Peak {
    watts: f64,
    decay_from: Duration,
}

#[derive(Default)]
pub struct PowerScaleTracker {
    documented: Option<f64>,
    peak: Option<Peak>,
    last_reading: Option<Duration>,
}

impl PowerScaleTracker {
    pub fn new(documented: Option<f64>) -> Self {
        Self {
            documented,
            ..Self::default()
        }
    }

    pub fn observe(&mut self, at: Duration, watts: Option<f64>) {
        if self.documented.is_some() {
            return;
        }
        let Some(watts) = watts.filter(|watts| watts.is_finite() && *watts > 0.0) else {
            self.last_reading = None;
            return;
        };
        let previous = self
            .last_reading
            .replace(at)
            .filter(|previous| at.saturating_sub(*previous) <= MAX_SAMPLE_GAP);
        match &mut self.peak {
            Some(peak) if watts < peak.watts => {
                // A returning reading cannot describe the load during a sampling gap.
                if let Some(previous) = previous {
                    let elapsed = at
                        .saturating_sub(previous.max(peak.decay_from))
                        .as_secs_f64();
                    if elapsed > 0.0 {
                        peak.watts =
                            watts + (peak.watts - watts) * (-elapsed / HALF_LIFE_SECONDS).exp2();
                    }
                }
            }
            _ => {
                self.peak = Some(Peak {
                    watts,
                    decay_from: at + HOLD,
                });
            }
        }
    }

    pub fn scale(&self) -> Option<PowerScale> {
        if let Some(watts) = self.documented {
            Some(PowerScale {
                source: Source::Table,
                watts,
            })
        } else {
            self.peak.as_ref().map(|peak| PowerScale {
                source: Source::PeakHold,
                watts: peak.watts,
            })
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
        assert_eq!(documented_watts("Apple M4", "Mac16,12"), None);
        assert_eq!(documented_watts("Apple M5", "Mac17,15"), None);
        assert_eq!(documented_watts("", "Mac17,15"), None);
        assert_eq!(documented_watts("Apple M4", ""), None);
    }

    #[test]
    fn observed_scale_rises_immediately_holds_and_decays_by_elapsed_time() {
        let mut tracker = PowerScaleTracker::default();
        let seconds = Duration::from_secs;
        for invalid in [0.0, -5.0, f64::NAN, f64::INFINITY] {
            tracker.observe(seconds(0), Some(invalid));
        }
        assert!(tracker.scale().is_none());
        tracker.observe(seconds(1), Some(30.0));
        tracker.observe(seconds(10), Some(110.0));
        assert_eq!(tracker.scale().unwrap().watts, 110.0);
        for second in 11..=85 {
            tracker.observe(seconds(second), Some(30.0));
        }
        assert_eq!(tracker.scale().unwrap().watts, 110.0);
        for second in 86..=145 {
            tracker.observe(seconds(second), Some(30.0));
        }
        assert!((tracker.scale().unwrap().watts - 70.0).abs() < 1e-9);
        for second in 146..=205 {
            tracker.observe(seconds(second), Some(30.0));
        }
        assert!((tracker.scale().unwrap().watts - 50.0).abs() < 1e-9);
        tracker.observe(seconds(206), Some(80.0));
        assert_eq!(tracker.scale().unwrap().watts, 80.0);
    }

    #[test]
    fn observed_scale_pauses_decay_across_gaps() {
        let mut tracker = PowerScaleTracker::default();
        let seconds = Duration::from_secs;
        tracker.observe(seconds(0), Some(110.0));
        tracker.observe(seconds(76), Some(30.0));
        assert_eq!(tracker.scale().unwrap().watts, 110.0);

        tracker.observe(Duration::from_millis(76_500), None);
        tracker.observe(seconds(77), Some(30.0));
        assert_eq!(tracker.scale().unwrap().watts, 110.0);

        tracker.observe(seconds(78), Some(30.0));
        let after_decay = tracker.scale().unwrap().watts;
        assert!(after_decay < 110.0);
        tracker.observe(seconds(438), Some(30.0));
        assert_eq!(tracker.scale().unwrap().watts, after_decay);
        tracker.observe(seconds(800), Some(120.0));
        assert_eq!(tracker.scale().unwrap().watts, 120.0);
    }
}
