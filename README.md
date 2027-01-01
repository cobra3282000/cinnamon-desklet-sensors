# Sensor Monitor — Cinnamon Desklet

A psensor-style Cinnamon desklet with configurable readings and status bars.
It monitors temperatures (°F by default, °C optional), fan speeds, fan/PWM
percentages, voltages, power, current, CPU/memory/swap/disk usage and NVIDIA
GPU temperature, usage, memory, fan and power. It also reads CPU package power
from the kernel RAPL powercap interface when available.

The package installs a udev rule (`99-rapl-readable.rules`) that makes the RAPL
`energy_uj` counter readable by regular users so the desklet can compute CPU
package watts. Without the rule, the "CPU Package Power" row stays empty (`—`).

## Installation

AcreetionOS / Arch-based systems (pre-built package):

```bash
sudo pacman -U cinnamon-desklet-sensors-1.0-1-any.pkg.tar.zst
```

Then right-click the desktop → **Add desklets** → **Sensor Monitor** → **Add**.

## Configuration

Right-click the desklet → **Configure**:

- Choose which readings are shown from the detected sensor list
- Rename any reading with a custom label
- Choose Fahrenheit or Celsius
- Toggle status bars and adjust bar height
- Adjust theme, width, font sizes, row spacing and update interval

Right-click → **Rescan sensors** adds hardware detected after the desklet was
first configured. Each desklet instance has its own configuration.

## Building from source

```bash
makepkg -sf
```

The desklet files live under `sensors@darren/`.

## License

MIT
