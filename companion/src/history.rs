use std::collections::{BTreeMap, HashMap, VecDeque};
use std::time::Duration;

use nix::time::{ClockId, clock_gettime};
use serde::Serialize;
use serde::ser::SerializeTuple;

use crate::metrics::{Metric, Observation};
use crate::power_scale::PowerScale;

const HISTORY_SIZE: usize = 600;
const WINDOW_SIZE: u64 = 72;
pub const EPOCH_MASK: u64 = (1 << 53) - 1;

pub fn sample_time() -> nix::Result<Duration> {
    // Rust's Instant stops during Mac sleep, which would hide gaps in the sample history.
    clock_gettime(ClockId::CLOCK_MONOTONIC).map(Duration::from)
}

fn sample_ticks(elapsed: Duration) -> u64 {
    // A sample up to 500 ms late still occupies its expected tick.
    ((elapsed.as_nanos() + 499_999_999) / 1_000_000_000) as u64
}

struct Sample {
    at: Duration,
    cursor: u64,
    values: Vec<Option<f64>>,
}

impl Sample {
    fn value(&self, index: usize) -> Option<f64> {
        // Samples predating a catalogue append lack the new column.
        self.values.get(index).copied().flatten()
    }
}

pub struct History {
    epoch: u64,
    registry: Vec<Metric>,
    indices: HashMap<String, usize>,
    samples: VecDeque<Sample>,
    power_scale: PowerScale,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    Second = 1,
    FiveSeconds = 5,
}

impl History {
    pub fn new(epoch: u64) -> Self {
        Self {
            epoch,
            registry: Vec::new(),
            indices: HashMap::new(),
            samples: VecDeque::with_capacity(HISTORY_SIZE),
            power_scale: PowerScale::default(),
        }
    }

    pub fn with_power_scale(mut self, scale: PowerScale) -> Self {
        self.power_scale = scale;
        self
    }

    pub fn push(&mut self, at: Duration, observations: Vec<Observation>) {
        let cursor = self.samples.back().map_or(1, |previous| {
            previous.cursor + sample_ticks(at.saturating_sub(previous.at)).max(1)
        });
        let mut values = vec![None; self.registry.len()];
        let mut catalogue_changed = false;

        for (mut metric, value) in observations {
            let value = value.filter(|value| value.is_finite());
            metric.max = metric.max.filter(|max| max.is_finite() && *max > 0.0);
            if let Some(&index) = self.indices.get(&metric.id) {
                let registered = &mut self.registry[index];
                if registered.max.is_none() && metric.max.is_some() {
                    registered.max = metric.max;
                    catalogue_changed = true;
                }
                values[index] = value;
            } else if value.is_some() {
                self.indices.insert(metric.id.clone(), self.registry.len());
                self.registry.push(metric);
                values.push(value);
                catalogue_changed = true;
            }
        }
        if catalogue_changed {
            self.epoch = (self.epoch + 1) & EPOCH_MASK;
        }
        if self.samples.len() == HISTORY_SIZE {
            self.samples.pop_front();
        }
        self.samples.push_back(Sample { at, cursor, values });
    }

    pub fn catalogue(&self) -> Catalogue<'_> {
        let mut metrics: Vec<_> = self.registry.iter().collect();
        metrics.sort_by(|left, right| left.sort_key().cmp(&right.sort_key()));
        Catalogue {
            v: 2,
            epoch: self.epoch,
            features: [],
            metrics,
        }
    }

    pub fn snapshot<'a>(
        &self,
        step: Step,
        after: u64,
        ids: &[&'a str],
        now: Duration,
    ) -> Snapshot<'a> {
        let latest = self.samples.back();
        let last = latest.map_or(0, |sample| match step {
            Step::Second => sample.cursor,
            Step::FiveSeconds => {
                // A missing tick is final once a sample collected now would occupy a later tick.
                let missed = sample_ticks(now.saturating_sub(sample.at)).saturating_sub(1);
                (sample.cursor + missed) / step as u64
            }
        });
        let step = step as u64;
        let lower_bound = last.saturating_sub(WINDOW_SIZE).max(after);
        let mut cols = Vec::new();
        let mut missing = Vec::new();
        let mut indices = Vec::new();
        for &id in ids {
            if let Some(&index) = self.indices.get(id) {
                cols.push(id);
                indices.push(index);
            } else {
                missing.push(id);
            }
        }

        let mut buckets = BTreeMap::<u64, Vec<Mean>>::new();
        for sample in &self.samples {
            let cursor = sample.cursor.div_ceil(step);
            if cursor > lower_bound && cursor <= last {
                let bucket = buckets
                    .entry(cursor)
                    .or_insert_with(|| (0..indices.len()).map(|_| Mean::default()).collect());
                for (mean, &index) in bucket.iter_mut().zip(&indices) {
                    mean.add(sample.value(index));
                }
            }
        }

        let power_scale = cols.contains(&"power.sys").then_some(self.power_scale);
        Snapshot {
            v: 2,
            epoch: self.epoch,
            step,
            last,
            age: latest.map(|sample| now.saturating_sub(sample.at).as_millis()),
            cols,
            missing,
            cur: indices
                .into_iter()
                .map(|index| latest.and_then(|sample| sample.value(index)))
                .collect(),
            rows: buckets
                .into_iter()
                .map(|(cursor, bucket)| Row(cursor, bucket.into_iter().map(Mean::mean).collect()))
                .collect(),
            power_scale,
        }
    }
}

#[derive(Default)]
struct Mean {
    sum: f64,
    count: u32,
}

impl Mean {
    fn add(&mut self, value: Option<f64>) {
        if let Some(value) = value {
            self.sum += value;
            self.count += 1;
        }
    }

    fn mean(self) -> Option<f64> {
        (self.count > 0).then(|| self.sum / f64::from(self.count))
    }
}

#[derive(Serialize)]
pub struct Catalogue<'a> {
    v: u8,
    epoch: u64,
    features: [&'static str; 0],
    metrics: Vec<&'a Metric>,
}

#[derive(Serialize)]
pub struct Snapshot<'a> {
    v: u8,
    epoch: u64,
    step: u64,
    pub last: u64,
    pub age: Option<u128>,
    cols: Vec<&'a str>,
    missing: Vec<&'a str>,
    cur: Vec<Option<f64>>,
    rows: Vec<Row>,
    #[serde(skip_serializing_if = "Option::is_none")]
    power_scale: Option<PowerScale>,
}

impl Snapshot<'_> {
    pub fn current(&self, id: &str) -> Option<f64> {
        self.cols
            .iter()
            .position(|&col| col == id)
            .and_then(|index| self.cur[index])
    }
}

struct Row(u64, Vec<Option<f64>>);

impl Serialize for Row {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut row = serializer.serialize_tuple(1 + self.1.len())?;
        row.serialize_element(&self.0)?;
        for column in &self.1 {
            row.serialize_element(column)?;
        }
        row.end()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::metrics::MacReading;

    fn observations(values: &[(&str, f64)]) -> Vec<Observation> {
        values
            .iter()
            .map(|&(id, value)| (Metric::new(id, "test.metric", "1"), Some(value)))
            .collect()
    }

    fn wire<T: Serialize>(body: T) -> Value {
        serde_json::to_value(body).unwrap()
    }

    #[test]
    fn empty_catalogue_and_projection_share_the_initial_epoch() {
        let history = History::new(100);
        assert_eq!(
            wire(history.catalogue()),
            json!({"v": 2, "epoch": 100, "features": [], "metrics": []})
        );
        assert_eq!(
            wire(history.snapshot(Step::Second, 0, &["cpu", "fan.0"], Duration::ZERO)),
            json!({
                "v": 2, "epoch": 100, "step": 1, "last": 0, "age": null,
                "cols": [], "missing": ["cpu", "fan.0"], "cur": [], "rows": [],
            })
        );
    }

    #[test]
    fn populated_catalogue_serializes_required_and_optional_metric_fields() {
        let mut history = History::new(100);
        let reading = MacReading {
            cpu: Some(0.125),
            ram_used: Some(22_000_000_000.0),
            ram_total: Some(34_359_738_368.0),
            ..MacReading::default()
        };
        history.push(Duration::ZERO, reading.observations());
        assert_eq!(
            wire(history.catalogue()),
            json!({
                "v": 2, "epoch": 101, "features": [],
                "metrics": [
                    {"id": "cpu", "name": "system.cpu.utilization", "unit": "1"},
                    {"id": "mem.used", "name": "system.memory.usage", "unit": "By",
                     "attrs": {"system.memory.state": "used"}, "max": 34_359_738_368.0}
                ],
            })
        );
    }

    #[test]
    fn sample_cursor_always_advances_and_rounds_half_second_ties_down() {
        let mut history = History::new(100);
        for (at, last) in [
            (Duration::ZERO, 1),
            (Duration::ZERO, 2),
            (Duration::from_millis(2_500), 4),
            (Duration::from_millis(5_000) + Duration::from_nanos(1), 7),
        ] {
            history.push(at, vec![]);
            let snapshot = history.snapshot(Step::Second, 0, &["cpu"], at);
            assert_eq!(snapshot.last, last, "at {at:?}");
        }
    }

    #[test]
    fn snapshots_keep_gaps_and_publish_completed_buckets_once() {
        let start = Duration::ZERO;
        let mut history = History::new(100);
        let ids = ["disk.w", "unknown", "gpu"];

        history.push(start, observations(&[("gpu", 0.25), ("disk.w", 200.0)]));
        history.push(
            start + Duration::from_millis(1_100),
            observations(&[("gpu", 0.75)]),
        );
        let second = wire(history.snapshot(
            Step::FiveSeconds,
            0,
            &ids,
            start + Duration::from_millis(1_350),
        ));
        assert_eq!(second["last"], 0);
        assert_eq!(second["rows"], json!([]));
        assert_eq!(second["age"], 250);
        assert_eq!(second["cols"], json!(["disk.w", "gpu"]));
        assert_eq!(second["missing"], json!(["unknown"]));
        assert_eq!(second["cur"], json!([null, 0.75]));

        history.push(start + Duration::from_secs(4), vec![]);
        let completed =
            wire(history.snapshot(Step::FiveSeconds, 0, &ids, start + Duration::from_secs(4)));
        assert_eq!(completed["last"], 1);
        assert_eq!(completed["rows"], json!([[1, 200.0, 0.5]]));
        let recent = wire(history.snapshot(Step::Second, 1, &ids, start + Duration::from_secs(4)));
        assert_eq!(recent["rows"], json!([[2, null, 0.75], [5, null, null]]));

        history.push(start + Duration::from_secs(10), vec![]);
        let gap =
            wire(history.snapshot(Step::FiveSeconds, 1, &ids, start + Duration::from_secs(11)));
        assert_eq!(gap["last"], 2);
        assert_eq!(gap["rows"], json!([]));
    }

    #[test]
    fn publishes_a_completed_bucket_once_during_an_outage() {
        let mut history = History::new(100);
        let ids = ["gpu"];
        for second in 0..4 {
            history.push(Duration::from_secs(second), observations(&[("gpu", 0.5)]));
        }
        let before = history.snapshot(Step::FiveSeconds, 0, &ids, Duration::from_millis(4_500));
        assert_eq!(before.last, 0);
        let during = history.snapshot(Step::FiveSeconds, 0, &ids, Duration::from_millis(4_501));
        assert_eq!(during.last, 1);
        assert_eq!(during.age, Some(1_501));
        assert_eq!(during.rows[0].1[0], Some(0.5));

        history.push(Duration::from_secs(7), vec![]);
        let resumed = history.snapshot(Step::FiveSeconds, 1, &ids, Duration::from_secs(7));
        assert_eq!(resumed.last, 1);
        assert!(resumed.rows.is_empty());
        let second = history.snapshot(Step::Second, 0, &ids, Duration::from_secs(7));
        assert_eq!(second.last, 8);
        assert_eq!(second.rows[4].0, 8);
    }

    #[test]
    fn bounds_history_and_snapshots() {
        let mut history = History::new(100);
        for offset in 0..700 {
            history.push(Duration::from_secs(offset), observations(&[("cpu", 0.0)]));
        }
        assert_eq!(history.samples.len(), 600);
        assert_eq!(history.samples.front().unwrap().cursor, 101);

        for step in [Step::Second, Step::FiveSeconds] {
            let response = wire(history.snapshot(step, 0, &["cpu"], Duration::from_secs(700)));
            let last = 700 / step as u64;
            let rows = response["rows"].as_array().unwrap();
            assert_eq!(rows.len(), 72);
            assert_eq!(rows[0], json!([last - 71, 0.0]));
            assert_eq!(rows[71], json!([last, 0.0]));
        }
    }

    #[test]
    fn appends_only_valid_first_readings_and_sorts_public_catalogue_without_reordering_rows() {
        let mut history = History::new(100);
        history.push(
            Duration::ZERO,
            observations(&[("cpu.10", 0.75), ("fan.0", f64::NAN)]),
        );
        assert_eq!(history.epoch, 101);
        let ids = ["cpu.2", "fan.0", "cpu.10", "cpu", "unknown"];
        let initial = wire(history.snapshot(Step::Second, 0, &ids, Duration::ZERO));
        assert_eq!(
            initial["missing"],
            json!(["cpu.2", "fan.0", "cpu", "unknown"])
        );
        history.push(
            Duration::from_secs(1),
            observations(&[("cpu.2", 0.25), ("cpu", 0.0)]),
        );
        assert_eq!(history.epoch, 102);
        let catalogue = history.catalogue();
        assert_eq!(
            catalogue
                .metrics
                .iter()
                .map(|metric| metric.id.as_str())
                .collect::<Vec<_>>(),
            ["cpu", "cpu.2", "cpu.10"]
        );
        let recent = wire(history.snapshot(Step::Second, 0, &ids, Duration::from_secs(1)));
        assert_eq!(recent["epoch"], catalogue.epoch);
        assert_eq!(recent["cols"], json!(["cpu.2", "cpu.10", "cpu"]));
        assert_eq!(recent["missing"], json!(["fan.0", "unknown"]));
        assert_eq!(
            recent["rows"],
            json!([[1, null, 0.75, null], [2, 0.25, null, 0.0]])
        );
    }

    #[test]
    fn latches_the_first_good_max_and_advances_only_on_the_fill_in() {
        let mut history = History::new(100);
        for (second, max) in [
            None,
            Some(0.0),
            Some(f64::INFINITY),
            Some(3600.0),
            None,
            Some(4000.0),
        ]
        .into_iter()
        .enumerate()
        {
            let mut metric = Metric::new("fan.1", "hw.fan.speed", "rpm");
            metric.max = max;
            history.push(
                Duration::from_secs(second as u64),
                vec![(metric, Some(3700.0))],
            );
            let catalogue = history.catalogue();
            let filled = second >= 3;
            assert_eq!(catalogue.epoch, if filled { 102 } else { 101 });
            assert_eq!(catalogue.metrics[0].max, filled.then_some(3600.0));
        }
        let recent = wire(history.snapshot(Step::Second, 0, &["fan.1"], Duration::from_secs(5)));
        assert_eq!(recent["rows"][0], json!([1, 3700.0]));
        assert_eq!(recent["cur"], json!([3700.0]));
    }

    #[test]
    fn disk_and_power_sources_keep_independent_history_when_one_stops_reading() {
        let mut history = History::new(100);
        let ids = [
            "disk.0.r",
            "disk.0.w",
            "disk.r",
            "disk.w",
            "power.sys",
            "power.chip",
        ];
        let initial = [
            ("disk.0.r", 12.34375),
            ("disk.0.w", 56.78125),
            ("disk.r", 100.0),
            ("disk.w", 250.0),
            ("power.sys", 90.125),
            ("power.chip", 17.875),
        ];
        for second in 0..5 {
            history.push(Duration::from_secs(second), observations(&initial));
        }
        let partial = [("disk.r", 90.0), ("disk.w", 210.0), ("power.chip", 18.0)];
        let now = Duration::from_secs(9);
        history.push(now, observations(&partial));
        let recent = wire(history.snapshot(Step::Second, 0, &ids, now));
        assert_eq!(recent["epoch"], 101);
        assert_eq!(
            recent["rows"][0],
            json!([1, 12.34375, 56.78125, 100.0, 250.0, 90.125, 17.875])
        );
        assert_eq!(recent["cur"], json!([null, null, 90.0, 210.0, null, 18.0]));
        let buckets = wire(history.snapshot(Step::FiveSeconds, 0, &ids, now));
        assert_eq!(buckets["last"], 2);
        assert_eq!(
            buckets["rows"][0],
            json!([1, 12.34375, 56.78125, 100.0, 250.0, 90.125, 17.875])
        );
        assert_eq!(
            buckets["rows"][1],
            json!([2, null, null, 90.0, 210.0, null, 18.0])
        );
        assert!(
            history
                .snapshot(Step::FiveSeconds, 2, &ids, now)
                .rows
                .is_empty()
        );

        history.push(Duration::from_secs(10), observations(&initial));
        assert_eq!(history.epoch, 101);
    }

    #[test]
    fn power_scale_is_additive_and_only_follows_projected_system_power() {
        for (scale, expected) in [
            (
                PowerScale::for_mac("Apple M5 Ultra", "Mac17,15"),
                json!({"source": "table", "watts": 385.0}),
            ),
            (
                PowerScale::for_mac("Apple M4", "Mac16,12"),
                json!({"source": "estimate", "watts": 45.0}),
            ),
            (
                PowerScale::default(),
                json!({"source": "estimate", "watts": 150.0}),
            ),
        ] {
            let mut history = History::new(100).with_power_scale(scale);
            let ids = ["power.chip", "power.sys"];
            let now = Duration::ZERO;
            let before = wire(history.snapshot(Step::Second, 0, &ids, now));
            assert_eq!(before["missing"], json!(ids));
            assert!(before.get("power_scale").is_none());

            history.push(
                now,
                observations(&[("power.sys", 100.0), ("power.chip", 15.0)]),
            );
            let recent = wire(history.snapshot(Step::Second, 0, &ids, now));
            assert_eq!(recent["cols"], json!(ids));
            assert_eq!(recent["cur"], json!([15.0, 100.0]));
            assert_eq!(recent["power_scale"], expected);
            let only_chip = wire(history.snapshot(Step::Second, 0, &ids[..1], now));
            assert!(only_chip.get("power_scale").is_none());

            let later = Duration::from_secs(2);
            history.push(later, observations(&[("power.sys", 480.0)]));
            let high = wire(history.snapshot(Step::Second, 1, &ids, later));
            assert_eq!(high["cur"], json!([null, 480.0]));
            assert_eq!(high["power_scale"], expected);

            let later = Duration::from_secs(100);
            history.push(later, observations(&[("power.chip", 20.0)]));
            let after = wire(history.snapshot(Step::FiveSeconds, 20, &ids, later));
            assert_eq!(after["cur"], json!([20.0, null]));
            assert_eq!(after["rows"], json!([]));
            assert_eq!(after["epoch"], recent["epoch"]);
            assert_eq!(after["power_scale"], expected);
        }
    }
}
