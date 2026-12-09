use std::error::Error;
use std::str::FromStr;
use std::time::Instant;

use super::{SampleSource, wait_for_sample};
use crate::metrics::{MacReading, Observation};

const RAM_TOTAL: u64 = 32 * 1024 * 1024 * 1024;

#[derive(Clone, Copy)]
pub enum Scenario {
    Steady,
    Ramp,
    Missing,
    MixedPages,
}

impl FromStr for Scenario {
    type Err = &'static str;

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        match name {
            "steady" => Ok(Self::Steady),
            "ramp" => Ok(Self::Ramp),
            "missing" => Ok(Self::Missing),
            "mixed-pages" => Ok(Self::MixedPages),
            _ => Err("Synthetic scenario must be steady, ramp, missing or mixed-pages"),
        }
    }
}

impl Scenario {
    fn reading(self, tick: u64) -> MacReading {
        let ramp = (tick % 20) as f64 / 19.0;
        let varying = if matches!(self, Self::Ramp | Self::MixedPages) {
            ramp
        } else {
            0.5
        };
        let mut reading = MacReading {
            cpu: Some(0.44),
            cores: (0..12)
                .map(|core| Some((varying + f64::from(core) / 12.0).fract()))
                .collect(),
            gpu: Some(0.98),
            ram_used: Some(22_000_000_000.0),
            ram_total: Some(RAM_TOTAL as f64),
            mem_pressure: Some(0.18 + varying * 0.36),
            mem_pressure_level: None,
            ssd: [Some(81_400_000.0), Some(48_500_000.0)],
            disk: [Some(90_000_000.0), Some(51_000_000.0)],
            cpu_temp: Some(66.0),
            gpu_temp: Some(65.0),
            power_sys: Some(202.0),
            power_chip: Some(25.0 + varying * 80.0),
            power_cpu: Some(8.0 + varying * 30.0),
            power_gpu: Some(10.0 + varying * 40.0),
            power_ane: Some(varying * 2.0),
            power_dram: Some(5.0 + varying * 5.0),
            rx: Some(1_200_000.0),
            tx: Some(300_000.0),
            fans: vec![
                macmon::FanMetric {
                    name: "fan0".into(),
                    rpm: 1000 + (varying * 1500.0) as u32,
                    max_rpm: Some(3625),
                },
                macmon::FanMetric {
                    name: "fan1".into(),
                    rpm: 1100 + (varying * 1400.0) as u32,
                    max_rpm: Some(3625),
                },
            ],
        };
        match self {
            Self::Steady => {}
            Self::Ramp => {
                reading.cpu = Some(ramp);
                reading.gpu = Some(1.0 - ramp);
                reading.ram_used = Some((RAM_TOTAL as f64 * (0.25 + ramp * 0.5)).round());
                reading.ssd = [
                    Some(ramp * 150_000_000.0),
                    Some((1.0 - ramp) * 150_000_000.0),
                ];
                reading.disk = reading.ssd.map(|rate| rate.map(|rate| rate + 1_000_000.0));
                reading.cpu_temp = Some(45.0 + ramp * 40.0);
                reading.gpu_temp = Some(60.0 + ramp * 15.0);
                reading.power_sys = Some(10.0 + ramp * 210.0);
                reading.power_chip = Some(8.0 + ramp * 97.0);
                reading.power_cpu = Some(1.0 + ramp * 37.0);
                reading.power_gpu = Some(2.0 + ramp * 48.0);
                reading.rx = Some(ramp * 2_000_000.0);
                reading.tx = Some((1.0 - ramp) * 2_000_000.0);
            }
            Self::Missing => {
                reading.cpu = (tick % 12 < 9).then_some(0.44);
                reading.gpu = None;
                reading.ssd[1] = None;
                reading.gpu_temp = None;
                reading.rx = None;
            }
            Self::MixedPages => {
                reading.cpu = Some(0.34 + ramp * 0.2);
                reading.gpu = Some(0.98 - ramp * 0.25);
                reading.ssd = [
                    Some(71_400_000.0 + ramp * 20_000_000.0),
                    Some(58_500_000.0 - ramp * 20_000_000.0),
                ];
                reading.disk = reading.ssd.map(|rate| rate.map(|rate| rate + 4_000_000.0));
                reading.cpu_temp = Some(62.0 + ramp * 8.0);
                reading.gpu_temp = Some(65.0 + ramp * 7.0);
                reading.power_sys = Some(172.0 + ramp * 60.0);
                reading.rx = Some(900_000.0 + ramp * 600_000.0);
                reading.tx = Some(400_000.0 - ramp * 200_000.0);
            }
        }
        reading
    }
}

pub struct Synthetic {
    scenario: Scenario,
    tick: u64,
    last_start: Instant,
}

impl Synthetic {
    pub fn new(scenario: Scenario) -> Self {
        Self {
            scenario,
            tick: 0,
            last_start: Instant::now(),
        }
    }
}

impl SampleSource for Synthetic {
    fn sample(&mut self) -> Result<Vec<Observation>, Box<dyn Error>> {
        wait_for_sample(&mut self.last_start);
        let reading = self.scenario.reading(self.tick);
        self.tick += 1;
        Ok(reading.observations())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::time::Duration;

    use serde_json::json;

    use super::*;
    use crate::history::{History, Step};

    #[test]
    fn rejects_unknown_synthetic_scenario_names() {
        for name in ["", "Steady", "mixed_pages", "random"] {
            assert!(name.parse::<Scenario>().is_err(), "accepted {name:?}");
        }
    }

    #[test]
    fn synthetic_scenarios_fill_the_raw_feed_and_keep_missing_values() {
        let ids = [
            "cpu",
            "gpu",
            "mem.used",
            "disk.0.r",
            "disk.0.w",
            "temp.cpu",
            "temp.gpu",
            "power.sys",
            "net.rx",
            "net.tx",
        ];
        let encode = |scenario: &str, tick| {
            let scenario = scenario.parse::<Scenario>().unwrap();
            let mut history = History::new(100);
            history.push(Duration::ZERO, scenario.reading(0).observations());
            let now = Duration::from_secs(1);
            history.push(now, scenario.reading(tick).observations());
            serde_json::to_value(history.snapshot(Step::Second, 0, &ids, now)).unwrap()
        };

        let steady = encode("steady", 0);
        assert_eq!(steady["cols"], json!(ids));
        assert_eq!(steady["missing"], json!([]));
        assert_eq!(
            steady["cur"],
            json!([
                0.44,
                0.98,
                22_000_000_000.0,
                81_400_000.0,
                48_500_000.0,
                66.0,
                65.0,
                202.0,
                1_200_000.0,
                300_000.0
            ])
        );
        assert_eq!(steady, encode("steady", 19));
        assert_eq!(encode("ramp", 0)["cur"][0], 0.0);
        assert_eq!(encode("ramp", 19)["cur"][0], 1.0);
        assert_eq!(encode("ramp", 20), encode("ramp", 0));
        let missing = encode("missing", 11);
        assert_eq!(
            missing["missing"],
            json!(["gpu", "disk.0.w", "temp.gpu", "net.rx"])
        );
        assert_eq!(
            missing["cur"],
            json!([null, 22_000_000_000.0, 81_400_000.0, 66.0, 202.0, 300_000.0])
        );
        assert_eq!(missing["rows"][1][0], 2);
        assert_eq!(
            &missing["rows"][1].as_array().unwrap()[1..],
            missing["cur"].as_array().unwrap()
        );
        let mixed = encode("mixed-pages", 0);
        assert_ne!(mixed, encode("mixed-pages", 19));
        assert!(
            mixed["cur"]
                .as_array()
                .unwrap()
                .iter()
                .all(serde_json::Value::is_number)
        );
    }

    #[test]
    fn synthetic_catalogue_describes_all_mac_metric_families() {
        let mut history = History::new(100);
        history.push(Duration::ZERO, Scenario::Steady.reading(0).observations());
        let body = serde_json::to_value(history.catalogue()).unwrap();
        let metrics = body["metrics"].as_array().unwrap();
        let ids: Vec<_> = metrics
            .iter()
            .map(|metric| metric["id"].as_str().unwrap())
            .collect();
        assert_eq!(
            ids,
            [
                "cpu",
                "cpu.0",
                "cpu.1",
                "cpu.2",
                "cpu.3",
                "cpu.4",
                "cpu.5",
                "cpu.6",
                "cpu.7",
                "cpu.8",
                "cpu.9",
                "cpu.10",
                "cpu.11",
                "disk.r",
                "disk.w",
                "disk.0.r",
                "disk.0.w",
                "fan.0",
                "fan.1",
                "gpu",
                "mem.pressure",
                "mem.used",
                "net.rx",
                "net.tx",
                "power.ane",
                "power.chip",
                "power.cpu",
                "power.dram",
                "power.gpu",
                "power.sys",
                "temp.cpu",
                "temp.gpu",
            ]
        );
        assert!(ids.iter().all(|id| crate::metrics::valid_id(id)));
        let identity = metrics
            .iter()
            .map(|metric| {
                (
                    metric["name"].as_str().unwrap(),
                    metric["attrs"].to_string(),
                )
            })
            .collect::<HashSet<_>>();
        assert_eq!(identity.len(), ids.len());
        let metric = |id| &metrics[ids.iter().position(|&candidate| candidate == id).unwrap()];
        assert_eq!(
            metric("cpu.10"),
            &json!({"id": "cpu.10", "name": "system.cpu.utilization", "unit": "1", "attrs": {"cpu.logical_number": 10}})
        );
        assert_eq!(metric("mem.used")["max"], json!(RAM_TOTAL as f64));
        assert_eq!(
            metric("fan.1"),
            &json!({"id": "fan.1", "name": "hw.fan.speed", "unit": "rpm", "attrs": {"hw.id": "fan1"}, "max": 3625.0})
        );
        assert_eq!(
            metric("disk.0.w")["attrs"],
            json!({"disk.io.direction": "write", "system.device.name": "disk0"})
        );
        assert_eq!(
            metric("disk.w")["attrs"],
            json!({"disk.io.direction": "write"})
        );
    }
}
