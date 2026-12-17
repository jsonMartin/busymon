# Widget visibility

## ADDED Requirements

### Requirement: Per-widget activity

CPU, GPU, Network, Disk and RAM SHALL each default to Always show. Hide when idle SHALL use an independent selection per widget type across configured pages. Existing disabled widgets SHALL remain disabled. CPU and GPU use utilization. Network and Disk SHALL use decimal MB/s regardless of display units.

#### Scenario: Selecting a direction

- **WHEN** configuring Network or Disk
- **THEN** choose either direction (the busier one by default), upload or download for Network, or read or write for Disk. The graph still displays both directions. Missing directions cannot establish quiet.

#### Scenario: Selecting sensitivity

- **WHEN** a preset is selected
- **THEN** apply its inclusive show and hide thresholds.

| Preset | CPU or GPU | Network | Disk |
| --- | --- | --- | --- |
| Sensitive | 10% / 3% | 0.01 / 0.003 | 0.1 / 0.03 |
| Balanced (initial preset) | 15% / 5% | 0.1 / 0.03 | 1 / 0.3 |
| Heavy use | 30% / 10% | 1 / 0.3 | 10 / 3 |

#### Scenario: Sustained activity

- **WHEN** a hidden widget reaches its show threshold for three consecutive fresh readings
- **THEN** it returns in its configured position and stays until fifteen consecutive quiet readings or five seconds without usable data. Intermediate readings break the streak. Missing data never counts as zero.

#### Scenario: Sampling jitter

- **WHEN** a poll repeats or skips a sample
- **THEN** duplicates never count twice. Bridge one skipped cursor only with its valid row. Break streaks on other gaps, ignore startup history and reset on a new session. Keep collecting hidden widgets.

### Requirement: Independent RAM trigger

RAM including RAM history SHALL allow either Mac memory pressure (Warning or higher by default, or Critical only) or percent of RAM used. It SHALL keep the selected RAM rendering. A separately configured pressure widget SHALL remain independent.

#### Scenario: Used memory

- **WHEN** the user chooses percent used
- **THEN** compare memory used divided by total RAM against selectable show/hide pairs of 70/65%, 80/75% or 90/85%. Use the same three and fifteen reading counts. For either RAM trigger show RAM after five seconds without usable trigger data.

#### Scenario: Pressure recovers

- **WHEN** pressure reaches the chosen level for three readings
- **THEN** show RAM until fifteen normal readings. Warning holds the current state in Critical only mode. If pressure data is unavailable for five seconds, show RAM using its existing display and missing-value rules.

### Requirement: Custom thresholds

Each numeric visibility trigger SHALL offer Custom alongside presets. Users SHALL set independent inclusive show and hide values in whole percentage points for CPU, GPU and RAM used, or decimal KB/s for Network and Disk. The hide value SHALL be lower than the show value. Visibility settings SHALL leave color thresholds and alerts unchanged.

#### Scenario: Custom values

- **WHEN** RAM used has custom values of 83% to show and 74% to hide
- **THEN** three readings at 83% reveal RAM and fifteen at 74% hide it. Values between those limits retain the current layout and break the count.

#### Scenario: Invalid custom values

- **WHEN** a custom pair is missing, equal, inverted, negative or outside its field bounds
- **THEN** keep the widget visible. After correction, start a fresh quiet count and keep it visible between thresholds.

#### Scenario: Discrete pressure levels

- **WHEN** RAM uses system pressure
- **THEN** offer only valid show and hide pairs of Warning and Normal, Critical and Warning, or Critical and Normal. The custom Critical and Warning pair hides at Warning or below. The Critical only preset continues to hide at Normal.

### Requirement: Stable page order

Configured two-, three- and four-column pages with filled enabled slots SHALL compact in original order, keeping at least one tile. Rotation timing, selection, history, alert priority, grids including their fallback, single and pair rotation SHALL remain unchanged.

#### Scenario: All widgets are idle

- **WHEN** every widget would hide
- **THEN** keep the first configured widget full width. Recompute all visible slots together on each update without saving the temporary layout.
