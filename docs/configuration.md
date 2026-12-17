# Configuration and pages

BusyMon's settings live in the Bar's own settings for the app. There are two ways in:

- **On the Bar.** Switch the mode selector to **Apps**, start BusyMon and select **Setup**. Press **Back** when you are done; settings are saved automatically.
- **In the web interface.** Connect the Bar by USB, open `http://10.0.4.20`, go to the **Apps** tab and click BusyMon. If BusyMon is running, click **Restart** to apply your changes.

Use **Setup** on the Bar for layouts, widgets, switches and levels. The colors themselves can only be edited in the web interface.

These are the steps in BUSY's guide, [Manage apps on BUSY Bar](https://docs.busy.app/bar/apps-and-integrations/manage-apps). The dial and buttons work in BusyMon itself; see [Controls](#controls).

- [Pages and layouts](#pages-and-layouts)
- [Widgets](#widgets)
- [Hide when idle](#hide-when-idle)
- [Units](#units)
- [Colors and thresholds](#colors-and-thresholds)
- [Threshold alerts](#threshold-alerts)
- [Rotation](#rotation)
- [Controls](#controls)
- [DEMO and NO MAC](#demo-and-no-mac)

## Pages and layouts

BusyMon has nine pages. Each page has a layout and a widget for each slot in that layout.

| Layout | Slots | Good for |
| --- | --- | --- |
| Full width | 1 | One widget with the longest history and the most detail |
| Split | 2 | Two widgets side by side |
| Three columns | 3 | The default first page |
| Four columns | 4 | The most widgets with graphs |
| 2 x 2 grid | 4 | Four readings with current-value meters |

![Centered three- and four-column pages above full-width RAM pressure history, a split CPU and GPU page and a 2 x 2 grid](media/feature-layouts.png)

These examples use simulated readings. Three- and four-column pages center the tiles with two pixels between them. The full-width example uses the optional RAM pressure history widget.

A 2 x 2 grid holds single-reading widgets. If a grid page contains a widget with more than one series (network, SSD, temperatures, fans, per-core CPU or power split), BusyMon shows that page as four columns instead.

In **Display**, **Show percent** is off by default. On three-column pages, CPU, GPU and RAM usage omit `%`, and Power shows whole watts without `W`. Memory pressure still shows `%`. The widgets use `CPU`, `GPU`, `RAM` and `PWR` when the label and reading fit. Three-digit readings use a one-letter label, such as `C 100` or `P 145`. Turn **Show percent** on to use one-letter labels with `%` for CPU, GPU and RAM and `W` for Power.

Out of the box:

| Page | Layout | Widgets |
| --- | --- | --- |
| 1 | Three columns | CPU, GPU, RAM |
| 2 | 2 x 2 grid | CPU, GPU, RAM, Power |
| 3 | Full width | Network |
| 4 | Full width | SSD |
| 5 | Full width | Temperatures |
| 6 | Full width | Per-core CPU |
| 7 | Full width | Memory pressure |
| 8 | Full width | Power split |
| 9 | Full width | Fans |

BusyMon opens on page 1. Later, it reopens on the page you last turned to with the dial or left with Back.

Each page has an **Include in rotation** switch. When rotation goes by configured pages, a page with the switch off is skipped by automatic rotation and stays reachable with the dial. Rotation by widget pair or single widget regroups the widgets: a widget found only on pages with the switch off is skipped by automatic rotation and stays reachable with the dial, and a widget that also sits on an included page still rotates.

## Widgets

Any widget can go in any slot. A slot can also be **Empty**.

| Widget | Shows |
| --- | --- |
| CPU | Overall CPU utilization |
| Per-core CPU | Current utilization as a bar per logical core, grouped when there are more cores than fit |
| GPU | GPU utilization |
| RAM | Memory used, as Activity Monitor reports it, or memory pressure. Choose with the widget's **Reading** setting. |
| Memory pressure | The system's memory pressure reading |
| RAM pressure history | Memory used and memory pressure in one graph: gray for memory used, with pressure filled in from the bottom in the color of the system's pressure level. Full width shows both readings. Narrower tiles show memory used, plus the pressure reading in the lower-right corner when RAM's **Show pressure % on narrow tiles** setting is on (off by default). The memory-used number follows RAM's color settings, as on the RAM tile; choose **System state** to color it by pressure level. |
| Power | System power in watts, or chip power when system power is unavailable |
| Power split | CPU, GPU and Neural Engine power, plus total system power (**P**). **P** replaces the DRAM column (**D**) from 1.0.0. |
| SSD | Read and write rates |
| Temperatures | CPU and GPU temperatures |
| Fans | Fan speeds |
| Network | Receive and transmit rates |

Which readings are available depends on your Mac. See [Readings on a Mac](companion.md#readings-on-a-mac). A series with no readings has no graph, and missing samples leave gaps in a graph.

The Power split total uses a fixed ceiling in watts. BusyMon uses Apple's measured wall power under test load when the Mac model and chip match a published configuration. Otherwise it estimates from the MacBook Air model or Apple M-series chip tier, with a 150 W default for unknown hardware, older feeds without a fixed scale, and DEMO. Wattage readings at or above the ceiling fill all ten rows. Available load and adapter wattage can vary. Compact Power split tiles label the busiest component. CPU, GPU and Neural Engine each use a 60 W scale. The standalone Power widget uses 250 W.

Each widget has a **Show widget** switch. Turning it off clears the slots assigned to that widget. A RAM slot whose **Reading** is memory pressure still follows RAM's switch and uses the memory pressure colors. A page with no widgets left is skipped.

| | |
| --- | --- |
| ![SSD page with read and write rates and a line graph](media/screens/4.png)<br>SSD, full width | ![Per-core CPU page with one bar per core](media/screens/6.png)<br>Per-core CPU |
| ![Fans page with fan speeds](media/screens/7.png)<br>Fans | ![Memory pressure percentage above its history graph](media/screens/8.png)<br>Memory pressure |

The BUSY Bar Emulator rendered these default BusyMon pages from simulated Mac readings. The images are enlarged ten times.

![Full-width RAM pressure history with memory used and pressure above a gray shell and colored pressure core](media/screens/11.png)

RAM pressure history is an optional widget. This custom full-width page shows it with simulated readings.

## Hide when idle

To give CPU and RAM more room on the first page, choose **Setup → GPU → Hide when idle → Balanced 15% / 5%**. The GPU appears after three consecutive readings at or above 15% and hides after fifteen at or below 5%. Readings between the two limits keep the current layout and restart the count.

| GPU active | GPU idle |
| --- | --- |
| ![CPU, GPU and RAM in three columns](media/screens/1.png) | ![CPU and RAM expand to fill the page](media/screens/12.png) |

The emulator shows simulated readings. The left image uses the default layout. The right uses the optional Balanced setting for GPU.

Each widget starts at **Always show**. A choice applies across split, three-column and four-column pages with every slot filled and enabled. Hidden widgets keep collecting readings and return in their original order. If all would hide, the first fills the page. Full-width pages, grids, pair and single-widget rotation, and DEMO keep their layouts.

| Preset | CPU or GPU | Network (MB/s) | SSD (MB/s) |
| --- | --- | --- | --- |
| Sensitive | 10% / 3% | 0.01 / 0.003 | 0.1 / 0.03 |
| Balanced | 15% / 5% | 0.1 / 0.03 | 1 / 0.3 |
| Heavy use | 30% / 10% | 1 / 0.3 | 10 / 3 |

The first value shows the widget and the second hides it. Network and SSD use the busier direction by default. You can choose upload or download, or read or write, and the graph still shows both.

**RAM** can follow memory pressure or the percentage of RAM used. For example, **Warning / Normal** shows RAM at Warning or higher and hides it after recovery to Normal. The same rule applies to RAM pressure history. Your RAM display and the separate Memory pressure widget stay unchanged.

**Custom** uses whole percentage points for CPU, GPU and RAM used, or decimal KB/s for Network and SSD regardless of display units. Set the hide value below the show value. Invalid pairs keep the widget visible. These settings leave colors and alerts alone.

Missing readings never count as zero. With hiding enabled, five seconds without usable data hides CPU, GPU, Network or SSD and keeps RAM visible. Choose **Always show** to restore a fixed column.

## Units

| Widget | Setting | Choices |
| --- | --- | --- |
| Network | **Units** | Bytes (KB/s, MB/s) or bits (Kb/s, Mb/s) |
| Temperatures | **Units** | Celsius or Fahrenheit |
| Network, SSD, Temperatures | **Show units** | On or off |

With **Show units** on, full-width network and SSD readings rescale to K, M or G with their unit, such as `2.1MB` or `340Kb`, and temperatures show `°C` or `°F` where they fit. Narrower tiles show megabytes or megabits per second, and switch to gigabytes or gigabits, such as `1G`, when the number does not fit.

Thresholds stay in kB/s, MB/s and degrees Celsius whichever display units you choose.

Network and SSD graphs scale to the busiest second on screen, with a small floor so an idle Mac stays flat.

## Colors and thresholds

By default, color tells you how hard something is working.

- **CPU, GPU, per-core bars and RAM** stay green up to 30%, then shade toward amber at 50% and red at 85%. RAM follows the percentage of memory used. Each graph column takes the color of its own reading.
- **Memory pressure** uses the system's reported pressure level for color.
- **Power** uses a fixed color.
- **Temperature readings** turn amber at 70 °C and red at 85 °C. CPU keeps purple and GPU blue for their labels and graph lines.

Each widget has a **Color mode**:

| Color mode | What it does |
| --- | --- |
| Usage gradient | CPU, per-core CPU, GPU and RAM only: your low, mid and high colors, with the low color held up to 30% (or up to the mid level, if that is lower) before it shades toward mid and high |
| Fixed | One color you choose. A widget with two series, such as network, uses it for the first series and a color derived from it for the second. |
| Thresholds | Your own low, mid and high colors, with the levels where mid and high start. The shading follows them. |
| System state | RAM and memory pressure only: follow the system's reported pressure level |
| Per part | Each part of the Power split widget has its own color. **Thresholds** colors the readings by level. The graphs keep their part colors. |

Defaults for each widget:

| Widget | Default color mode | Mid starts at | High starts at |
| --- | --- | --- | --- |
| CPU | Usage gradient | 50% | 85% |
| Per-core CPU | Usage gradient | 50% | 85% |
| GPU | Usage gradient | 50% | 85% |
| RAM | Usage gradient | 50% | 85% |
| Memory pressure | System state | 60% | 85% |
| Temperatures | Thresholds | 70 °C | 85 °C |
| Power | Fixed | 150 W | 250 W |
| Power split | Per part | 30 W | 50 W |
| SSD | Fixed | 100 MB/s | 200 MB/s |
| Network | Fixed | 500 kB/s | 1500 kB/s |
| Fans | Fixed | 2000 RPM | 3000 RPM |

A widget's levels apply only while its color mode is **Thresholds** or **Usage gradient**. Switch to one of those modes before adjusting a widget that starts in another mode.

On network, SSD and temperature pages, thresholds color only the readings, so each line keeps its own color.

## Threshold alerts

In **Setup → Threshold alerts**, turn on **Enable alerts** and select one metric. Alerts are off by default, including after an upgrade. They work while BusyMon is open, even when the selected metric is on another page.

- **CPU** uses a utilization threshold from 1% to 99%, with 90% as the default. **Critical memory pressure** uses the Mac's reported critical state. The CPU threshold applies only to CPU.
- **Sustain** is how long the reading must stay high before a cue. It defaults to 30 seconds. BusyMon waits for a current reading on the clear side before arming.
- **Cooldown** sets how long to wait before another crossing can start. It defaults to 60 seconds. A crossing that starts during cooldown stays silent until the reading clears and crosses again.
- **Output** defaults to **LED only**, which shows a labeled two-second cue. **LED + chime** adds one short sound at the Bar's current volume.

BusyMon refreshes these settings about every 10 seconds while open. To apply edits immediately, restart it from the Bar's web interface.

## Rotation

BusyMon rotates pages every five seconds by default. The **Rotation** settings are:

| Setting | Choices |
| --- | --- |
| **Rotate by** | Configured pages, widget pairs, or single widgets |
| **Seconds per page** | 2 to 60 |

You can also set the interval on the Bar. Press Start and check the notice. If it says **ROTATE OFF**, press Start again. Turn the dial while **ROTATE ON** is showing. Turn clockwise for a longer interval or counterclockwise for a shorter one. The dial steps through 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 45 and 60 seconds. Each turn updates the notice and keeps it open for another moment. BusyMon remembers the dial setting when the notice closes or you press Back. Changing the interval in the Bar's settings replaces the dial setting.

## Controls

| Control | Action |
| --- | --- |
| Dial | Turn to switch pages. The page stays for a full rotation interval after each turn. While **ROTATE ON** is showing, turn clockwise for a longer interval or counterclockwise for a shorter one. |
| Start | While readings are showing, turn automatic rotation off or on. BusyMon remembers the choice. When you turn rotation on, you can adjust the interval until the **ROTATE ON** notice closes. |
| OK | Leave DEMO for the **NO MAC** screen, or start DEMO from it. |
| Back | Exit BusyMon. It reopens on the same page. |

## DEMO and NO MAC

The first time BusyMon opens, it shows a short welcome.

When BusyMon starts and the companion does not answer, it starts **DEMO** after about three seconds. DEMO uses simulated readings. The label in the lower-left corner dims after five seconds and brightens again at ten seconds so you can see the graph behind it. BusyMon returns to live readings when it receives a current sample from the companion.

Press OK in DEMO for **NO MAC**, which alternates between a reminder to run the companion and a hint for returning to the demo. Press OK again to go back to DEMO.

If the companion stops answering while BusyMon shows live readings, **NO MAC** appears when the newest sample is 15 seconds old.

| | |
| --- | --- |
| ![NO MAC screen with a reminder to run the companion](media/screens/9.png)<br>NO MAC: run the companion | ![NO MAC screen with the hint that OK returns to DEMO](media/screens/10.png)<br>NO MAC: OK returns to DEMO |
