# RAM pressure history

## Purpose

Show how RAM use and system pressure changed over time in an opt-in BUSY Bar slot, with a color-independent cue for current pressure and a marker for reported swap use.

## Requirements

### Requirement: Opt-in RAM slot and layout behavior

The existing slot picker SHALL offer **RAM pressure history**. A plain **RAM** slot SHALL keep its existing graph and color behavior. The new choice applies to the Used view in full-width, split, three-column and four-column layouts. The grid SHALL keep its existing meter. The RAM visibility setting, pressure-only reading and pressure leg of Alternate SHALL keep their existing behavior. Pair and single rotation SHALL retain the selected slot choice.

#### Scenario: Compare the two slot choices

- **WHEN** a page shows the opt-in slot beside plain RAM
- **THEN** only the opt-in Used graph uses the pressure overlay. Check the full, split, three- and four-column widths, grid fallback and both rotation modes.

### Requirement: Pressure-tinted history

History columns SHALL keep their usual memory-use heights and use the pressure level from the same sample. Levels `1`, `2` and `4` use the configured RAM low, mid and high colors. A column with unknown pressure SHALL use neutral ink. Missing memory samples SHALL leave gaps.

#### Scenario: Warning after normal

- **WHEN** a warning sample follows a normal sample
- **THEN** The current column uses the mid color and the header has two marks. Older columns keep the color of their own samples.

#### Scenario: Pressure history in the first DEMO slot

- **WHEN** the four-column DEMO page starts with a 15-pixel pressure history tile and two renders share the current reading but the 14 preceding pressure codes are all normal in one render and all critical in the other
- **THEN** draw the yellow DEMO badge in that tile's header in place of the label and numeric reading. Keep the pressure marks, swap marker and history visible. The two histories render differently below the same header. Live mode with identical readings restores the RAM header and leaves the graph unchanged. Preserve badge behavior in other layouts and widgets.

#### Scenario: Incomplete history

- **WHEN** a sample has an unknown pressure code or memory use is missing
- **THEN** use neutral ink for the pressure color or leave a gap for missing memory.

### Requirement: Color-independent current pressure

The row below the header SHALL show one mark for normal, two for warning and three for critical pressure. The marks SHALL remain distinguishable at zero use and when all configured colors match. Missing, invalid or stale current pressure SHALL leave the row without pressure marks.

#### Scenario: Normal pressure

- **WHEN** the current sample has normal pressure
- **THEN** The current column uses the low color and the header has one pressure mark.

#### Scenario: Warning pressure

- **WHEN** the current sample has warning pressure
- **THEN** the current column uses the mid color and the header has two marks.

#### Scenario: Critical pressure

- **WHEN** the current sample has critical pressure
- **THEN** The current column uses the high color and the header has three marks, including at zero use.

#### Scenario: Same colors or missing current pressure

- **WHEN** all colors match, or pressure is stale, missing or invalid
- **THEN** marks remain distinguishable at matching colors and zero use. Invalid current pressure leaves no marks.

### Requirement: Swap marker

A fresh positive `mem.swap.used` reading SHALL show an `S` over the oldest end of the graph. The marker SHALL clear at zero, on missing data or when the current sample becomes stale. It SHALL leave the newest graph columns visible. The existing Mac companion does not publish this optional reading. The Bar's labeled DEMO feed provides synthetic swap without changing the companion.

#### Scenario: Swap appears and clears

- **WHEN** fresh positive swap is followed by a fresh zero or missing value
- **THEN** A fresh positive swap value draws `S`. The next fresh zero or missing value removes it without changing the other columns.

#### Scenario: Stale swap

- **WHEN** a positive swap sample becomes stale
- **THEN** clear the marker and leave the newest history columns visible.

### Requirement: Physical demo and distribution boundary

A physical demonstration SHALL use a sideloaded development build on a Bar paired with an Apple Silicon Mac. Regular Bar installs and updates SHALL use the BUSY Bar Apps Catalog. The development build and sideload instructions stay in CONTRIBUTING.md.

#### Scenario: Observe one full demo cycle

- **WHEN** the three-column page selects RAM pressure history and BusyMon starts without a running companion
- **THEN** observe a full labeled DEMO cycle, distinguish the pressure marks independently of color, check older columns retain their hues, and see `S` appear and clear.
