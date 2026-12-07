use serde::Serialize;
use serde_json::{Value, json};

#[derive(Serialize)]
pub struct Metric {
    pub id: String,
    name: &'static str,
    unit: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    attrs: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
}

impl Metric {
    pub fn new(id: impl Into<String>, name: &'static str, unit: &'static str) -> Self {
        Self {
            id: id.into(),
            name,
            unit,
            attrs: None,
            max: None,
        }
    }

    fn with_attrs(mut self, attrs: Value) -> Self {
        self.attrs = Some(attrs);
        self
    }

    pub fn sort_key(&self) -> (&str, Option<usize>, &str) {
        let mut parts = self.id.split('.');
        let family = parts.next().unwrap_or_default();
        let instance = parts.next().and_then(|part| part.parse().ok());
        (family, instance, &self.id)
    }
}

pub type Observation = (Metric, Option<f64>);

pub fn valid_id(id: &str) -> bool {
    if id.len() > 32 {
        return false;
    }
    let mut segments = id.split('.');
    let valid = segments.by_ref().take(3).all(|segment| {
        !segment.is_empty()
            && segment.bytes().all(|byte| {
                byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-')
            })
    });
    valid && segments.next().is_none()
}

#[derive(Default)]
pub struct MacReading {
    pub cpu: Option<f64>,
    pub cores: Vec<Option<f64>>,
    pub gpu: Option<f64>,
    pub ram_used: Option<f64>,
    pub ram_total: Option<f64>,
    pub mem_pressure: Option<f64>,
    pub mem_pressure_level: Option<f64>,
    pub ssd: [Option<f64>; 2],
    pub disk: [Option<f64>; 2],
    pub cpu_temp: Option<f64>,
    pub gpu_temp: Option<f64>,
    pub power_sys: Option<f64>,
    pub power_chip: Option<f64>,
    pub power_cpu: Option<f64>,
    pub power_gpu: Option<f64>,
    pub power_ane: Option<f64>,
    pub power_dram: Option<f64>,
    pub rx: Option<f64>,
    pub tx: Option<f64>,
    pub fans: Vec<macmon::FanMetric>,
}

impl MacReading {
    pub fn observations(self) -> Vec<Observation> {
        let mut memory = Metric::new("mem.used", "system.memory.usage", "By")
            .with_attrs(json!({"system.memory.state": "used"}));
        memory.max = self.ram_total;

        let disk = |id, direction, device, value| {
            let mut attrs = json!({"disk.io.direction": direction});
            if let Some(device) = device {
                attrs["system.device.name"] = json!(device);
            }
            (
                Metric::new(id, "system.disk.io", "By/s").with_attrs(attrs),
                value,
            )
        };
        let temp = |id, hw_id, value| {
            (
                Metric::new(id, "hw.temperature", "Cel").with_attrs(json!({"hw.id": hw_id})),
                value,
            )
        };
        let power = |id, hw_id, hw_type, value| {
            (
                Metric::new(id, "hw.power", "W")
                    .with_attrs(json!({"hw.id": hw_id, "hw.type": hw_type})),
                value,
            )
        };
        let net = |id, direction, value| {
            (
                Metric::new(id, "system.network.io", "By/s")
                    .with_attrs(json!({"network.io.direction": direction})),
                value,
            )
        };

        let mut observations = vec![
            (Metric::new("cpu", "system.cpu.utilization", "1"), self.cpu),
            (
                Metric::new("gpu", "hw.gpu.utilization", "1")
                    .with_attrs(json!({"hw.id": "gpu0", "hw.gpu.task": "general"})),
                self.gpu,
            ),
            (memory, self.ram_used),
            (
                Metric::new("mem.pressure", "busymon.memory.pressure", "1"),
                self.mem_pressure,
            ),
            (
                Metric::new("mem.pressure.level", "busymon.memory.pressure.level", "1"),
                self.mem_pressure_level,
            ),
            disk("disk.0.r", "read", Some("disk0"), self.ssd[0]),
            disk("disk.0.w", "write", Some("disk0"), self.ssd[1]),
            disk("disk.r", "read", None, self.disk[0]),
            disk("disk.w", "write", None, self.disk[1]),
            temp("temp.cpu", "cpu0", self.cpu_temp),
            temp("temp.gpu", "gpu0", self.gpu_temp),
            (
                Metric::new("power.sys", "hw.host.power", "W"),
                self.power_sys,
            ),
            (
                Metric::new("power.chip", "busymon.chip.power", "W"),
                self.power_chip,
            ),
            power("power.cpu", "cpu0", "cpu", self.power_cpu),
            power("power.gpu", "gpu0", "gpu", self.power_gpu),
            power("power.ane", "ane0", "busymon.ane", self.power_ane),
            power("power.dram", "mem0", "memory", self.power_dram),
            net("net.rx", "receive", self.rx),
            net("net.tx", "transmit", self.tx),
        ];
        observations.extend(self.cores.into_iter().enumerate().map(|(core, value)| {
            (
                Metric::new(format!("cpu.{core}"), "system.cpu.utilization", "1")
                    .with_attrs(json!({"cpu.logical_number": core})),
                value,
            )
        }));
        observations.extend(self.fans.into_iter().filter_map(|fan| {
            let instance = fan.name.strip_prefix("fan")?.parse::<usize>().ok()?;
            let mut metric = Metric::new(format!("fan.{instance}"), "hw.fan.speed", "rpm")
                .with_attrs(json!({"hw.id": fan.name}));
            metric.max = fan.max_rpm.map(f64::from);
            Some((metric, Some(f64::from(fan.rpm))))
        }));
        observations
    }
}
