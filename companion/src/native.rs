use std::ffi::c_char;
use std::process::{Command, Output};
use std::ptr::null_mut;
use std::time::Instant;

use core_foundation::base::{CFType, TCFType, kCFAllocatorDefault};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use macmon::sources::IOServiceIterator;
use nix::libc;

use super::{IOObjectRelease, IORegistryEntryCreateCFProperty};

unsafe extern "C" {
    fn mach_port_deallocate(task: u32, port: u32) -> i32;
    fn IOBSDNameMatching(port: u32, options: u32, name: *const c_char) -> CFDictionaryRef;
    fn IOServiceGetMatchingService(port: u32, matching: CFDictionaryRef) -> u32;
    fn IOObjectConformsTo(object: u32, class: *const c_char) -> i32;
    fn IORegistryEntryGetParentEntry(entry: u32, plane: *const c_char, parent: *mut u32) -> i32;
    fn IORegistryEntryGetRegistryEntryID(entry: u32, id: *mut u64) -> i32;
}

const CPU_STATES: usize = libc::CPU_STATE_MAX as usize;
pub type CpuTicks = Vec<[u32; CPU_STATES]>;

pub fn mac_identity() -> Option<(String, String)> {
    mac_identity_with(Command::output)
}

fn mac_identity_with(
    run: impl FnOnce(&mut Command) -> std::io::Result<Output>,
) -> Option<(String, String)> {
    let output =
        run(Command::new("/usr/sbin/sysctl").args(["-e", "machdep.cpu.brand_string", "hw.model"]))
            .ok()?;
    let text = std::str::from_utf8(&output.stdout).ok()?;
    // sysctl can return one named value even if the other key is unavailable.
    let value = |prefix| {
        text.lines()
            .find_map(|line| line.strip_prefix(prefix))
            .map_or("", str::trim)
    };
    let brand = value("machdep.cpu.brand_string=");
    let model = value("hw.model=");
    (!brand.is_empty() || !model.is_empty()).then(|| (brand.into(), model.into()))
}

#[allow(deprecated)]
pub fn cpu_ticks() -> Option<CpuTicks> {
    let mut processor_count = 0;
    let mut info = null_mut();
    let mut info_count = 0;
    // Mach grants a send right for the host and allocates the returned buffer in our task.
    let task = unsafe { libc::mach_task_self() };
    let host = unsafe { libc::mach_host_self() };
    if host == 0 {
        return None;
    }
    let status = unsafe {
        let status = libc::host_processor_info(
            host,
            libc::PROCESSOR_CPU_LOAD_INFO,
            &mut processor_count,
            &mut info,
            &mut info_count,
        );
        mach_port_deallocate(task, host);
        status
    };
    if status != libc::KERN_SUCCESS || info.is_null() {
        return None;
    }

    let word_count = info_count as usize;
    let count = processor_count as usize;
    let ticks = (count > 0 && count.checked_mul(CPU_STATES) == Some(word_count)).then(|| {
        // PROCESSOR_CPU_LOAD_INFO returns contiguous groups of four unsigned tick counters.
        unsafe { std::slice::from_raw_parts(info.cast::<[u32; CPU_STATES]>(), count) }.to_vec()
    });
    unsafe {
        libc::vm_deallocate(
            task,
            info as usize,
            word_count * size_of::<libc::integer_t>(),
        )
    };
    ticks
}

pub fn cpu_usage(previous: &[[u32; CPU_STATES]], current: &[[u32; CPU_STATES]]) -> Option<f64> {
    if previous.len() != current.len() {
        return None;
    }
    let mut busy = 0_u64;
    let mut total = 0_u64;
    for (previous, current) in previous.iter().zip(current) {
        for (state, (&previous, &current)) in previous.iter().zip(current).enumerate() {
            let delta = u64::from(current.checked_sub(previous)?);
            if state != libc::CPU_STATE_IDLE as usize {
                busy += delta;
            }
            total += delta;
        }
    }
    (total != 0).then(|| busy as f64 / total as f64)
}

pub fn cpu_usage_per_core(previous: &CpuTicks, current: &CpuTicks) -> Vec<Option<f64>> {
    if previous.len() != current.len() {
        return Vec::new();
    }
    previous
        .iter()
        .zip(current)
        .map(|(previous, current)| {
            cpu_usage(
                std::slice::from_ref(previous),
                std::slice::from_ref(current),
            )
        })
        .collect()
}

struct RegistryEntry(u32);

impl Drop for RegistryEntry {
    fn drop(&mut self) {
        unsafe { IOObjectRelease(self.0) };
    }
}

impl RegistryEntry {
    fn parent(&self) -> Option<Self> {
        let mut parent = 0;
        let status =
            unsafe { IORegistryEntryGetParentEntry(self.0, c"IOService".as_ptr(), &mut parent) };
        if status != libc::KERN_SUCCESS || parent == 0 {
            return None;
        }
        Some(Self(parent))
    }

    fn property(&self, name: &'static str) -> Option<CFType> {
        let key = CFString::from_static_string(name);
        let value = unsafe {
            IORegistryEntryCreateCFProperty(
                self.0,
                key.as_concrete_TypeRef(),
                kCFAllocatorDefault,
                0,
            )
        };
        (!value.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(value) })
    }
}

pub fn has_installed_battery() -> bool {
    IOServiceIterator::new("AppleSmartBattery").is_ok_and(|mut services| {
        services.any(|(entry, _)| {
            // A desktop may publish the service with BatteryInstalled set to false.
            RegistryEntry(entry)
                .property("BatteryInstalled")
                .and_then(|value| value.downcast::<CFBoolean>())
                .is_none_or(bool::from)
        })
    })
}

pub fn raw_system_power(
    has_battery: bool,
    mut read: impl FnMut(&str) -> Option<f32>,
) -> Option<f64> {
    // The DC keys describe whole-system draw only on Macs without an internal battery.
    let keys: &[_] = if has_battery {
        &["PSTR"]
    } else {
        &["PSTR", "PDTR", "PD0R"]
    };
    keys.iter().find_map(|key| {
        read(key)
            .filter(|watts| watts.is_finite() && *watts > 0.0)
            .map(f64::from)
    })
}

fn dict_value(dictionary: &CFDictionary, key: &'static str) -> Option<CFType> {
    let value = dictionary.find(CFString::from_static_string(key).as_CFTypeRef())?;
    Some(unsafe { CFType::wrap_under_get_rule(*value) })
}

pub struct SsdCounters {
    driver: u64,
    at: Instant,
    read: u64,
    written: u64,
}

impl SsdCounters {
    pub fn read() -> Option<Self> {
        let matching = unsafe { IOBSDNameMatching(0, 0, c"disk0".as_ptr()) };
        if matching.is_null() {
            return None;
        }
        let media = unsafe { IOServiceGetMatchingService(0, matching) };
        if media == 0 {
            return None;
        }
        let media = RegistryEntry(media);
        if unsafe { IOObjectConformsTo(media.0, c"IOMedia".as_ptr()) } == 0
            || !bool::from(media.property("Whole")?.downcast::<CFBoolean>()?)
        {
            return None;
        }

        // The media hangs off the counter-owning driver, whose provider describes the drive.
        let driver = media.parent()?;
        if unsafe { IOObjectConformsTo(driver.0, c"IOBlockStorageDriver".as_ptr()) } == 0 {
            return None;
        }
        let device = driver.parent()?;
        let protocol = device
            .property("Protocol Characteristics")?
            .downcast::<CFDictionary>()?;
        let info = device
            .property("Device Characteristics")?
            .downcast::<CFDictionary>()?;
        if dict_value(&protocol, "Physical Interconnect Location")?.downcast::<CFString>()?
            != CFString::from_static_string("Internal")
            || dict_value(&info, "Medium Type")?.downcast::<CFString>()?
                != CFString::from_static_string("Solid State")
        {
            return None;
        }

        let mut id = 0;
        if unsafe { IORegistryEntryGetRegistryEntryID(driver.0, &mut id) } != libc::KERN_SUCCESS {
            return None;
        }
        let counters = driver.property("Statistics")?.downcast::<CFDictionary>()?;
        let at = Instant::now();
        let bytes = |key| {
            u64::try_from(
                dict_value(&counters, key)?
                    .downcast::<CFNumber>()?
                    .to_i64()?,
            )
            .ok()
        };
        Some(Self {
            driver: id,
            at,
            read: bytes("Bytes (Read)")?,
            written: bytes("Bytes (Write)")?,
        })
    }

    pub fn rates_since(&self, previous: &Self) -> Option<[f64; 2]> {
        let seconds = self.at.checked_duration_since(previous.at)?.as_secs_f64();
        if self.driver != previous.driver || seconds == 0.0 {
            return None;
        }
        let read = self.read.checked_sub(previous.read)?;
        let written = self.written.checked_sub(previous.written)?;
        Some([read as f64 / seconds, written as f64 / seconds])
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn sysctl_preserves_partial_identity_and_rejects_unusable_output() {
        use std::os::unix::process::ExitStatusExt;

        let read = |code, stdout: &[u8]| {
            mac_identity_with(|cmd| {
                assert_eq!(cmd.get_program(), "/usr/sbin/sysctl");
                assert!(
                    cmd.get_args()
                        .eq(["-e", "machdep.cpu.brand_string", "hw.model"])
                );
                Ok(Output {
                    status: std::process::ExitStatus::from_raw(code << 8),
                    stdout: stdout.to_vec(),
                    stderr: Vec::new(),
                })
            })
        };
        assert_eq!(
            read(0, b"hw.model= model \nmachdep.cpu.brand_string=chip\n"),
            Some(("chip".into(), "model".into()))
        );
        assert_eq!(
            read(1, b"hw.model=model\n"),
            Some((String::new(), "model".into()))
        );
        assert_eq!(
            read(1, b"machdep.cpu.brand_string=chip\n"),
            Some(("chip".into(), String::new()))
        );
        assert_eq!(read(0, b"hw.model= \nother=chip\n"), None);
        assert_eq!(read(0, b"hw.model=\xff"), None);
        assert_eq!(
            mac_identity_with(|_| Err(std::io::ErrorKind::NotFound.into())),
            None
        );
    }

    #[test]
    fn raw_system_power_uses_the_first_positive_sensor_for_the_machine() {
        let sample = |has_battery, readings: [Option<f32>; 3]| {
            raw_system_power(has_battery, |key| match key {
                "PSTR" => readings[0],
                "PDTR" => readings[1],
                "PD0R" => readings[2],
                _ => panic!("Unexpected power sensor: {key}"),
            })
        };
        assert_eq!(
            sample(false, [Some(12.5), Some(25.0), Some(30.0)]),
            Some(12.5)
        );
        assert_eq!(
            sample(false, [Some(0.0), Some(25.0), Some(30.0)]),
            Some(25.0)
        );
        assert_eq!(sample(false, [Some(0.0), None, Some(30.0)]), Some(30.0));
        assert_eq!(sample(false, [None, Some(0.0), None]), None);
        assert_eq!(
            sample(false, [Some(f32::INFINITY), Some(f32::NAN), Some(-3.0)]),
            None
        );
        assert_eq!(
            sample(true, [Some(12.5), Some(25.0), Some(30.0)]),
            Some(12.5)
        );
        assert_eq!(sample(true, [Some(0.0), Some(25.0), Some(30.0)]), None);
        assert_eq!(sample(true, [None, Some(25.0), Some(30.0)]), None);
    }

    #[test]
    fn cpu_uses_overall_tick_share_and_rejects_invalid_pairs() {
        let previous = [[10, 10, 10, 10], [20, 20, 20, 20]];
        let current = [[14, 12, 12, 12], [22, 22, 42, 24]];
        assert_eq!(cpu_usage(&previous, &current), Some(0.4));
        assert_eq!(cpu_usage(&previous, &previous), None);
        assert_eq!(cpu_usage(&current, &previous), None);
        assert_eq!(cpu_usage(&previous[..1], &current), None);
        assert_eq!(cpu_usage(&[[0; 4]], &[[0, 0, 100, 0]]), Some(0.0));
    }

    #[test]
    fn per_core_cpu_usage_keeps_ordinal_indices_through_a_counter_reset() {
        let previous = vec![[10, 10, 10, 10], [20, 20, 20, 20], [0; 4]];
        let current = vec![[14, 12, 12, 12], [22, 22, 42, 24], [0, 0, 100, 0]];
        assert_eq!(
            cpu_usage_per_core(&previous, &current),
            [Some(0.8), Some(8.0 / 30.0), Some(0.0)]
        );
        let mut reset = current;
        reset[1] = [0; 4];
        assert_eq!(cpu_usage(&previous, &reset), None);
        assert_eq!(
            cpu_usage_per_core(&previous, &reset),
            [Some(0.8), None, Some(0.0)]
        );
        reset.pop();
        assert!(cpu_usage_per_core(&previous, &reset).is_empty());
    }

    #[test]
    fn ssd_rates_distinguish_idle_from_a_reset_or_replacement() {
        let previous = SsdCounters {
            driver: 1,
            at: Instant::now(),
            read: 100,
            written: 200,
        };
        let mut current = SsdCounters {
            at: previous.at + Duration::from_secs(2),
            ..previous
        };
        assert_eq!(current.rates_since(&previous), Some([0.0, 0.0]));
        current.read += 3;
        current.written += 5;
        assert_eq!(current.rates_since(&previous), Some([1.5, 2.5]));
        current.written = 10;
        assert_eq!(current.rates_since(&previous), None);
        current.written = 300;
        current.driver = 2;
        assert_eq!(current.rates_since(&previous), None);
        assert_eq!(previous.rates_since(&previous), None);
    }
}
