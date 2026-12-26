# BusyMon

How busy is your machine? Monitor it on your desk.

BusyMon turns the BUSY Bar into a live performance monitor for your Mac. It shows CPU, per-core CPU, GPU, RAM, memory pressure, power, power split, SSD activity, temperatures, fans and network, refreshed once a second over USB. Try every page in the built-in DEMO with no computer at all. Live readings need an Apple Silicon Mac and the BusyMon companion.

- **Nine pages, five layouts.** Full width, split, three columns, four columns or a 2 x 2 grid, with the widgets you choose.
- **Hide when idle.** Let CPU and RAM expand while the GPU is idle. Choose when CPU, GPU, RAM, Network and SSD appear on column pages. All stay visible by default.
- **Color that means something.** CPU and GPU readings stay green when the Mac is calm and shade to amber and red as it works harder. Set your own colors and levels for each widget.
- **Dial and buttons.** Turn the dial to switch pages, press Start to turn rotation off or on, and turn the dial while ROTATE ON is showing to set the rotation interval from 2 to 60 seconds.
- **Your units.** Network in bytes or bits per second, temperatures in Celsius or Fahrenheit.
- **Private.** Readings travel over the USB cable. BusyMon sends no data to the internet.

## Setup

BusyMon reads your Mac through a small companion program that you install on it. Live readings need an Apple Silicon Mac, the only platform BusyMon is tested on so far. Linux and Windows support is coming soon.

1. Install BusyMon on the Bar from the [BUSY Bar Apps Catalog](https://apps.busy.app/).
2. Install the companion on your Mac by following the setup guide at https://github.com/jsonMartin/busymon#install
3. Connect the BUSY Bar to the Mac by USB and open BusyMon.

## Without a Mac

If BusyMon starts without a sample from the companion, it opens DEMO after about three seconds. DEMO uses simulated readings and labels every screen that shows them. Press OK to switch between DEMO and the NO MAC screen. A current sample from the companion brings up live readings by itself. After live readings have appeared, NO MAC takes over when the newest sample is 15 seconds old.

## Controls

- **Dial:** switch pages, or set the rotation interval while ROTATE ON is showing.
- **Start:** turn automatic rotation off or on.
- **OK:** switch between DEMO and the NO MAC screen.
- **Back:** exit. BusyMon reopens on the same page.

Source, documentation and roadmap: https://github.com/jsonMartin/busymon

GNU General Public License, version 3 only (GPL-3.0-only).
