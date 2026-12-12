# RAM pressure history

## Purpose

Show RAM use and system pressure over time in an opt-in BUSY Bar slot.

## Requirements

### Requirement: Opt-in RAM slot and layout behavior

The existing slot picker SHALL offer **RAM pressure history**. A plain **RAM** slot SHALL keep its existing graph and color behavior. The new choice applies to the Used view in full-width, split, three-column and four-column layouts. The grid SHALL keep its existing meter. The RAM visibility setting, pressure-only reading and pressure leg of Alternate SHALL keep their existing behavior. Pair and single rotation SHALL retain the selected slot choice.

#### Scenario: Compare the two slot choices

- **WHEN** a page shows the opt-in slot beside plain RAM
- **THEN** only the opt-in Used graph uses the pressure overlay. The grid continues to use the plain RAM meter and rotation preserves the configured slot.

### Requirement: Layered RAM and pressure history

At 72, 35, 22 and 15 pixels wide, each history column SHALL show a gray shell scaled to RAM used and a colored core scaled to pressure, sharing the baseline on row 15 and a height of 10 rows. The core is drawn over the shell, even when pressure exceeds RAM use. The sample's macOS pressure level selects green for normal (1), amber for warning (2), red for critical (4), or gray when the level is unknown. Each column uses a dim body and a brighter top. A missing sample leaves that layer blank.

#### Scenario: Pressure changes independently of RAM use

- **WHEN** a normal sample is followed by a warning sample at the same RAM usage and a higher pressure percentage
- **THEN** the gray shell keeps its height, the new core rises to the new pressure with amber ink, and the older core stays green at its original height.

### Requirement: RAM and pressure readings

The RAM number SHALL use the same color as a plain RAM tile with the same settings and sample, whether or not the tile shows a pressure reading. Choosing RAM's **System state** color mode colors it by pressure level. At full width, show a gray RAM label and the RAM percentage on the left, and a gray PRESS label with the pressure percentage in its level color on the right. At 35, 22 and 15 pixels wide, match the plain RAM header's label and unit.

#### Scenario: Change RAM color settings

- **WHEN** the RAM color mode changes from a usage gradient to a fixed color
- **THEN** the RAM number takes the fixed color and the pressure core and pressure number retain their pressure-level colors.

### Requirement: Optional corner pressure reading

The RAM settings SHALL offer **Show pressure % on narrow tiles**, defaulting to off, including for existing settings without the key. When enabled on a 35-, 22- or 15-pixel RAM pressure history tile, show the current pressure in its pressure-level color at the bottom right, starting at row 11, with a dark box and one dark pixel of left margin. The corner reading uses a percent sign when the RAM header shows one. The full-width tile always shows pressure in its header.

#### Scenario: Enable the corner reading

- **WHEN** the toggle is enabled on a split page and then on a four-column page
- **THEN** the split tile shows both percent signs and the four-column tile shows both as bare numbers. Turning the toggle off clears the corner reading and restores the graph in that space.

### Requirement: DEMO and display palette

DEMO SHALL draw its label over the lower-left corner of the screen, independent of page layout. The underlying widgets SHALL keep their headers, graphs and corner readings. Each bitmap SHALL fit the 32-color XPM palette limit.

#### Scenario: Show simulated readings

- **WHEN** DEMO starts
- **THEN** the amber label starts at 80% opacity for five seconds, fades to 20% over one second, stays dim for three seconds and fades back over one second. This cycle repeats across page changes. The label clears when simulated readings leave the screen.

#### Scenario: Compare normal and critical DEMO history

- **WHEN** two four-column DEMO frames have the same current reading but different preceding pressure levels
- **THEN** the first history tile keeps its header and shows the corresponding history colors under the overlay.

### Requirement: Physical demo and distribution boundary

A physical demonstration SHALL use a sideloaded development build on a Bar paired with an Apple Silicon Mac. Regular Bar installs and updates SHALL use the BUSY Bar Apps Catalog. The development build and sideload instructions stay in CONTRIBUTING.md.

#### Scenario: Observe one full demo cycle

- **WHEN** the three-column page selects RAM pressure history and BusyMon starts without a running companion
- **THEN** the labeled DEMO shows varying RAM and pressure heights with the pressure level of each sample visible in the history.
