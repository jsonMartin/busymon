mod doctor;
mod history;
mod http;
mod metrics;
mod native;
mod power_scale;
mod synthetic;
mod usb;

use std::env;
use std::error::Error;
use std::fs::File;
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use core_foundation::base::{CFAllocatorRef, CFType, CFTypeRef, TCFType, kCFAllocatorDefault};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use macmon::sources::{IOServiceIterator, SMC};

use history::{EPOCH_MASK, History, sample_time};
use metrics::{MacReading, Observation};
use native::{
    CpuTicks, SsdCounters, cpu_ticks, cpu_usage, cpu_usage_per_core, has_installed_battery,
    mac_identity, raw_system_power,
};
use power_scale::PowerScale;
use synthetic::Synthetic;

unsafe extern "C" {
    fn IORegistryEntryCreateCFProperty(
        entry: u32,
        key: CFStringRef,
        allocator: CFAllocatorRef,
        options: u32,
    ) -> CFTypeRef;
    fn IOObjectRelease(object: u32) -> u32;
}

/// The GPU driver's "Device Utilization %", the figure Stats shows. macmon's `gpu_active_ratio`
/// counts every brief wake at the lowest clock as busy, so it read 50–74 % on an idle desktop.
/// The driver reports the busy share since the previous read by any process (macmon and Stats
/// included), so reads less than about 100 ms apart come back near 0.
fn gpu_utilization() -> Option<f64> {
    let key = CFString::from_static_string("PerformanceStatistics");
    IOServiceIterator::new("IOAccelerator")
        .ok()?
        .find_map(|(entry, _)| {
            let stats = unsafe {
                IORegistryEntryCreateCFProperty(
                    entry,
                    key.as_concrete_TypeRef(),
                    kCFAllocatorDefault,
                    0,
                )
            };
            unsafe { IOObjectRelease(entry) };
            if stats.is_null() {
                return None;
            }
            let stats =
                unsafe { CFType::wrap_under_create_rule(stats) }.downcast::<CFDictionary>()?;
            let percent =
                stats.find(CFString::from_static_string("Device Utilization %").as_CFTypeRef())?;
            unsafe { CFType::wrap_under_get_rule(*percent) }
                .downcast::<CFNumber>()?
                .to_f64()
        })
        .map(|percent| percent / 100.0)
        .filter(|ratio| (0.0..=1.0).contains(ratio))
}

trait SampleSource {
    fn sample(&mut self) -> Result<Vec<Observation>, Box<dyn Error>>;
}

struct Macmon {
    sampler: macmon::Sampler,
    smc: Option<SMC>,
    has_battery: bool,
    last_start: Instant,
    cpu_ticks: Option<CpuTicks>,
    ssd: Option<SsdCounters>,
}

impl Macmon {
    fn new() -> Result<Self, Box<dyn Error>> {
        let sampler = macmon::Sampler::new()?;
        Ok(Self {
            sampler,
            smc: SMC::new().ok(),
            has_battery: has_installed_battery(),
            last_start: Instant::now(),
            cpu_ticks: cpu_ticks(),
            ssd: SsdCounters::read(),
        })
    }
}

fn wait_for_sample(last_start: &mut Instant) {
    thread::sleep(Duration::from_secs(1).saturating_sub(last_start.elapsed()));
    *last_start = Instant::now();
}

impl SampleSource for Macmon {
    fn sample(&mut self) -> Result<Vec<Observation>, Box<dyn Error>> {
        wait_for_sample(&mut self.last_start);
        // macmon reads the GPU driver's statistics during each sample, which restarts the
        // utilization window, so the GPU read must come first to cover the whole second.
        let gpu = gpu_utilization();
        let metrics = self.sampler.get_metrics_now()?;
        // macmon can replace a zero system sensor reading with chip power.
        let power_sys = self
            .smc
            .as_mut()
            .and_then(|smc| raw_system_power(self.has_battery, |key| smc.read_float_val(key).ok()));

        let previous_ticks = std::mem::replace(&mut self.cpu_ticks, cpu_ticks());
        let ticks = previous_ticks.as_ref().zip(self.cpu_ticks.as_ref());
        let cpu = ticks.and_then(|(previous, current)| cpu_usage(previous, current));
        let cores = ticks.map_or_else(Vec::new, |(previous, current)| {
            cpu_usage_per_core(previous, current)
        });

        let previous_ssd = std::mem::replace(&mut self.ssd, SsdCounters::read());
        let ssd = self
            .ssd
            .as_ref()
            .zip(previous_ssd.as_ref())
            .and_then(|(current, previous)| current.rates_since(previous))
            .map_or([None; 2], |rates| rates.map(Some));

        Ok(MacReading {
            cpu,
            cores,
            gpu,
            ssd,
            ..macmon_reading(metrics, power_sys)
        }
        .observations())
    }
}

fn macmon_reading(metrics: macmon::Metrics, power_sys: Option<f64>) -> MacReading {
    // macmon adds Energy Model deltas unchecked, so a counter reset can read as negative
    // watts. The Bar rejects a whole reply that carries one, so a negative part is a gap.
    let part = |watts: f32| (watts >= 0.0).then_some(f64::from(watts));
    MacReading {
        ram_used: Some(metrics.memory.ram_usage as f64),
        ram_total: Some(metrics.memory.ram_total as f64),
        mem_pressure: metrics
            .memory
            .pressure_percent
            .map(|percent| f64::from(percent) / 100.0),
        // macmon reads the sysctl once and normalizes the XNU dispatch flags to ordinals.
        mem_pressure_level: match metrics.memory.pressure_level {
            Some(0) => Some(1.0),
            Some(1) => Some(2.0),
            Some(2) => Some(4.0),
            _ => None,
        },
        disk: [metrics.disk_read, metrics.disk_write].map(|rate| rate.map(|n| n as f64)),
        cpu_temp: metrics.temp.cpu_temp_avg.map(f64::from),
        gpu_temp: metrics.temp.gpu_temp_avg.map(f64::from),
        power_sys,
        power_chip: Some(f64::from(metrics.chip_power)),
        power_cpu: part(metrics.cpu_power),
        power_gpu: part(metrics.gpu_power),
        power_ane: part(metrics.ane_power),
        power_dram: (metrics.ram_power.is_finite() && metrics.ram_power > 0.0)
            .then_some(f64::from(metrics.ram_power)),
        rx: metrics.net_in.map(|rate| rate as f64),
        tx: metrics.net_out.map(|rate| rate as f64),
        fans: metrics.fans,
        ..MacReading::default()
    }
}

fn publish(history: &Mutex<History>, source: &mut impl SampleSource) -> Result<(), Box<dyn Error>> {
    let reading = source.sample()?;
    let at = sample_time()?;
    history.lock().unwrap().push(at, reading);
    Ok(())
}

fn collect(history: &Mutex<History>) -> ! {
    let mut delay = Duration::from_secs(1);
    loop {
        let result: Result<(), _> = Macmon::new().and_then(|mut source| {
            loop {
                publish(history, &mut source)?;
                delay = Duration::from_secs(1);
            }
        });
        let error = result.unwrap_err();
        eprintln!(
            "macmon sampler failed: {error}. Retrying in {} s.",
            delay.as_secs()
        );
        thread::sleep(delay);
        delay = (delay * 2).min(Duration::from_secs(30));
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    let status = dispatch(&args, doctor::run, run_companion)?;
    if status != 0 {
        std::process::exit(status);
    }
    Ok(())
}

fn dispatch(
    args: &[String],
    doctor: impl FnOnce() -> i32,
    companion: impl FnOnce(Option<Synthetic>) -> Result<(), Box<dyn Error>>,
) -> Result<i32, Box<dyn Error>> {
    let synthetic =
        match args {
            [command] if command == "doctor" => return Ok(doctor()),
            [flag] if flag == "--version" => {
                println!("busymon-companion {}", env!("CARGO_PKG_VERSION"));
                return Ok(0);
            }
            [] => None,
            [flag, scenario] if flag == "--synthetic" => Some(Synthetic::new(scenario.parse()?)),
            _ => return Err(
                "Usage: busymon-companion [doctor | --version | --synthetic steady|ramp|missing|mixed-pages]"
                    .into(),
            ),
        };
    companion(synthetic)?;
    Ok(0)
}

fn run_companion(synthetic: Option<Synthetic>) -> Result<(), Box<dyn Error>> {
    let mut random = [0_u8; 8];
    File::open("/dev/urandom")?.read_exact(&mut random)?;
    let epoch = u64::from_ne_bytes(random) & EPOCH_MASK;
    let mut history = History::new(epoch);
    if synthetic.is_none()
        && let Some((brand, model)) = mac_identity()
    {
        history = history.with_power_scale(PowerScale::for_mac(&brand, &model));
    }
    let history = Arc::new(Mutex::new(history));
    let sampler_history = Arc::clone(&history);
    thread::Builder::new()
        .name("macmon".into())
        .spawn(move || {
            if let Some(mut source) = synthetic {
                loop {
                    if let Err(error) = publish(&sampler_history, &mut source) {
                        eprintln!("Synthetic sample failed: {error}");
                    }
                }
            }
            collect(&sampler_history);
        })?;
    http::listen(&history);
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde_json::json;

    use super::*;

    #[test]
    fn version_exits_before_doctor_or_the_companion_starts() {
        let status = dispatch(
            &["--version".to_string()],
            || panic!("doctor ran"),
            |_| panic!("companion started"),
        )
        .unwrap();
        assert_eq!(status, 0);
    }

    #[test]
    fn native_memory_pressure_level_emits_xnu_codes_and_keeps_missing_samples() {
        let id = "mem.pressure.level";
        let ids = [id];
        let mut history = History::new(0);
        let levels = [None, Some(3), Some(0), Some(1), Some(2), None];
        for (tick, level) in levels.into_iter().enumerate() {
            let mut metrics = macmon::Metrics::default();
            metrics.memory.pressure_level = level;
            let at = Duration::from_secs(tick as u64);
            history.push(at, macmon_reading(metrics, None).observations());
            if tick < 2 {
                let snapshot =
                    serde_json::to_value(history.snapshot(history::Step::Second, 0, &ids, at))
                        .unwrap();
                assert_eq!(snapshot["missing"], json!([id]));
            }
        }

        let catalogue = serde_json::to_value(history.catalogue()).unwrap();
        let metric = catalogue["metrics"]
            .as_array()
            .unwrap()
            .iter()
            .find(|metric| metric["id"] == id)
            .unwrap();
        assert_eq!(
            *metric,
            json!({"id": id, "name": "busymon.memory.pressure.level", "unit": "1"})
        );
        let snapshot = serde_json::to_value(history.snapshot(
            history::Step::Second,
            0,
            &ids,
            Duration::from_secs(5),
        ))
        .unwrap();
        assert_eq!(snapshot["cur"], json!([null]));
        assert_eq!(
            snapshot["rows"],
            json!([
                [1, null],
                [2, null],
                [3, 1.0],
                [4, 2.0],
                [5, 4.0],
                [6, null]
            ])
        );
    }

    #[test]
    fn native_mapping_keeps_zero_readings_and_uses_stable_fan_names() {
        let mut metrics = macmon::Metrics {
            disk_read: Some(0),
            disk_write: Some(10),
            net_in: Some(0),
            sys_power: 21.0,
            chip_power: 21.0,
            fans: vec![macmon::FanMetric {
                name: "fan1".into(),
                rpm: 0,
                max_rpm: None,
            }],
            ..macmon::Metrics::default()
        };
        metrics.memory.pressure_percent = Some(26);
        let readings = MacReading {
            ssd: [Some(1.0), Some(2.0)],
            ..macmon_reading(metrics, None)
        };
        let mut history = History::new(0);
        history.push(Duration::ZERO, readings.observations());
        let ids = [
            "disk.0.r",
            "disk.0.w",
            "disk.r",
            "disk.w",
            "net.rx",
            "mem.pressure",
            "power.chip",
            "power.ane",
            "fan.1",
            "fan.0",
            "power.sys",
            "power.dram",
        ];
        let snapshot =
            serde_json::to_value(history.snapshot(history::Step::Second, 0, &ids, Duration::ZERO))
                .unwrap();
        assert_eq!(
            snapshot["cur"],
            json!([1.0, 2.0, 0.0, 10.0, 0.0, 0.26, 21.0, 0.0, 0.0])
        );
        assert_eq!(
            snapshot["missing"],
            json!(["fan.0", "power.sys", "power.dram"])
        );

        for (tick, raw_watts, ram_power) in
            [(1, Some(12.5), 1.25), (2, Some(21.0), 0.0), (3, None, 0.0)]
        {
            let metrics = macmon::Metrics {
                sys_power: 21.0,
                chip_power: 21.0,
                ram_power,
                ..macmon::Metrics::default()
            };
            history.push(
                Duration::from_secs(tick),
                macmon_reading(metrics, raw_watts).observations(),
            );
        }
        let snapshot = serde_json::to_value(history.snapshot(
            history::Step::Second,
            0,
            &["power.sys", "power.dram"],
            Duration::from_secs(3),
        ))
        .unwrap();
        assert_eq!(
            snapshot["rows"],
            json!([
                [1, null, null],
                [2, 12.5, 1.25],
                [3, 21.0, null],
                [4, null, null]
            ])
        );
    }

    #[test]
    fn native_mapping_turns_negative_power_parts_into_gaps() {
        let mut history = History::new(0);
        for (tick, cpu_power, gpu_power, ane_power) in [
            (0, 1.5, 2.0, 0.25),
            (1, -0.5, -12.0, -0.25),
            (2, 0.0, 0.0, 0.0),
        ] {
            let metrics = macmon::Metrics {
                cpu_power,
                gpu_power,
                ane_power,
                ..macmon::Metrics::default()
            };
            history.push(
                Duration::from_secs(tick),
                macmon_reading(metrics, None).observations(),
            );
        }
        let snapshot = serde_json::to_value(history.snapshot(
            history::Step::Second,
            0,
            &["power.cpu", "power.gpu", "power.ane"],
            Duration::from_secs(2),
        ))
        .unwrap();
        assert_eq!(
            snapshot["rows"],
            json!([
                [1, 1.5, 2.0, 0.25],
                [2, null, null, null],
                [3, 0.0, 0.0, 0.0]
            ])
        );
    }

    #[test]
    #[ignore = "requires a supported physical Mac"]
    fn samples_native_cpu_gpu_and_internal_ssd() {
        let (brand, model) = mac_identity().expect("read the Mac chip and model with sysctl");
        let power_scale = PowerScale::for_mac(&brand, &model);
        println!("Mac identity: {brand} / {model}");
        let mut sampler = Macmon::new().expect("initialize macmon");
        let reading = sampler.sample().expect("take one native sample");
        let now = sample_time().unwrap();
        let values: HashMap<_, _> = reading
            .iter()
            .map(|(metric, value)| (metric.id.as_str(), *value))
            .collect();
        let cpu = values["cpu"].expect("CPU host ticks");
        let gpu = values["gpu"].expect("GPU device utilization");
        let read = values["disk.0.r"].expect("internal SSD read rate");
        let write = values["disk.0.w"].expect("internal SSD write rate");
        assert!(values["cpu.0"].is_some_and(|ratio| (0.0..=1.0).contains(&ratio)));
        assert!((0.0..=1.0).contains(&cpu));
        assert!((0.0..=1.0).contains(&gpu));
        assert!(read.is_finite() && read >= 0.0);
        assert!(write.is_finite() && write >= 0.0);
        println!(
            "Native sample: cpu_ratio={cpu}, gpu_utilization={gpu}, ssd_read={read} B/s, ssd_write={write} B/s, ram_used={:?} B, cpu_temp={:?} °C, gpu_temp={:?} °C, system_power={:?} W, chip_power={:?} W, rx={:?} B/s, tx={:?} B/s",
            values["mem.used"],
            values["temp.cpu"],
            values["temp.gpu"],
            values["power.sys"],
            values["power.chip"],
            values["net.rx"],
            values["net.tx"]
        );
        let system_power = values["power.sys"];
        let mut history = History::new(0).with_power_scale(power_scale);
        history.push(now, reading);
        let response =
            serde_json::to_value(history.snapshot(history::Step::Second, 0, &["power.sys"], now))
                .unwrap();
        println!("Serialized /v2/samples snapshot: {response}");
        if let Some(watts) = system_power {
            assert!(watts.is_finite() && watts > 0.0);
            assert_eq!(response["power_scale"], json!(power_scale));
        } else {
            assert!(response.get("power_scale").is_none());
        }
    }
}
